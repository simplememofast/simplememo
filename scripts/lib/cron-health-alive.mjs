/**
 * Cron Health（cron-health.yml）自身が動いているかを、別のワークフロー（autopilot-health.yml）から見る。
 * Cron Health はほかの定期実行を見張るが、自分が止まったことは知らせられない。
 * 逆向き（autopilot-health.yml の起動）は cron-silence.mjs が見る。
 *
 * ラベルは ops/cron-failure と分ける。同じにすると Cron Health が自分の Issue と取り違え、閉じられなくなる。
 */
export const LABEL = 'ops/cron-health-silent';
const TITLE = 'cron監視: 見張り（Cron Health）自身が動いていません';
const FILE = 'cron-health.yml';
const MAX_SILENCE_HOURS = 28; // 日次24時間＋起動の遅れ4時間（cron-silence.mjs と同じ）

/** 動いていない理由。動いていれば null。読めない・形が違うときは例外にし、「動いている」にも「止まった」にもしない。 */
export function silentReason({ workflow, runs, total, now }) {
  if (workflow?.path !== `.github/workflows/${FILE}` || typeof workflow.state !== 'string' || !Array.isArray(runs)
    || !Number.isSafeInteger(total) || total < runs.length || (total > 0 && !runs.length)) {
    throw new Error('Cron Health の状態を確認できない');
  }
  if (workflow.state !== 'active') return `ワークフローが無効になっている（${workflow.state}）`;
  const [last] = runs;
  if (!last) return '定期起動の記録が無い';
  const at = Date.parse(last.created_at);
  if (!Number.isFinite(at) || at > now) throw new Error('Cron Health の起動時刻を確認できない');
  if (now - at > MAX_SILENCE_HOURS * 3600e3) return `直近${MAX_SILENCE_HOURS}時間に定期起動が無い（最後は ${last.created_at}）`;
  if (last.status === 'completed' && last.conclusion !== 'success') return `最後の定期起動が ${last.conclusion} で終わった`;
  return null;
}

export async function watchCronHealth({ github, context, core, now = Date.now() }) {
  const { owner, repo } = context.repo, target = { owner, repo };
  const { data: workflow } = await github.rest.actions.getWorkflow({ ...target, workflow_id: FILE });
  const { data } = await github.rest.actions.listWorkflowRuns({ ...target, workflow_id: FILE, event: 'schedule', branch: 'main', per_page: 1 });
  const reason = silentReason({ workflow, runs: data?.workflow_runs, total: data?.total_count, now });

  const { data: open } = await github.rest.issues.listForRepo({ ...target, state: 'open', labels: LABEL, per_page: 10 });
  // 人が同じラベルを付けた別の Issue や PR は書き換えない。
  const issue = open.find((i) => !i.pull_request && i.user?.login === 'github-actions[bot]');
  const stamp = `_[autopilot-health.yml](${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}) による自動投稿_`;
  if (!reason) {
    // 始まっただけ（待ち・実行中）の回は、直った証拠にしない。
    const [last] = data.workflow_runs, recovered = last.status === 'completed' && last.conclusion === 'success';
    if (issue && !recovered) {
      core.notice(`Cron Health は起動している（${last.status}）。成功を見るまで #${issue.number} は閉じない`);
      return null;
    }
    if (issue) {
      await github.rest.issues.createComment({ ...target, issue_number: issue.number, body: `定期起動の成功を確認できたためクローズします。\n\n${stamp}` });
      await github.rest.issues.update({ ...target, issue_number: issue.number, state: 'closed' });
    }
    core.notice(`Cron Health は動いている${issue ? ` — #${issue.number} をクローズ` : ''}`);
    return null;
  }
  const body = [`**${reason}**`, '', 'これが止まっている間、ほかの定期実行が落ちても Issue は立たない。', '',
    `1. [Cron Health の実行の一覧](${context.serverUrl}/${owner}/${repo}/actions/workflows/${FILE}) で、無効になっていないか・最後の回がなぜ落ちたかを見る`,
    '2. 無効なら「Enable workflow」を押す。落ちているなら、ログの最初のエラーを直す',
    '3. 直ると、次の回がこの Issue を閉じる', '', stamp].join('\n');
  if (issue) await github.rest.issues.update({ ...target, issue_number: issue.number, body });
  else {
    try { await github.rest.issues.getLabel({ ...target, name: LABEL }); }
    catch { await github.rest.issues.createLabel({ ...target, name: LABEL, color: 'B60205', description: '定期実行の見張り（Cron Health）自身が動いていない' }); }
    await github.rest.issues.create({ ...target, labels: [LABEL], title: TITLE, body });
  }
  core.warning(`Cron Health: ${reason}`);
  return reason;
}
