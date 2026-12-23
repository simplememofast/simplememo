/**
 * 登録状態の公開 Issue（1件だけ・本文を毎日書き換える）。index-status.yml の github-script から呼ぶ。
 * 受け取るのは件数だけの報告（publicReport）で、ページ名は入らない。
 *
 * ラベルは scripts/health-intake.mjs の HEALTH_LABELS に入れない。いつも開いている Issue なので、
 * 入れると毎日「人の対応」として台帳に載る。
 */
import { REPO, alertKey, alertText } from './index-status.mjs';

export const LABEL = 'ops/index-status';
export const TITLE = '検索の登録状態（毎日書き換わる・件数だけ）';
const MARKER = /<!-- index-status ([A-Za-z0-9+/=]+) -->/;
const unmark = mark => { try { return JSON.parse(Buffer.from(mark, 'base64').toString('utf8')); } catch { return null; } };

export async function publishIssue({ github, context, core, report, markdown }) {
  const { owner, repo } = context.repo, target = { owner, repo };
  if (`${owner}/${repo}` !== REPO || report?.schema !== 1 || typeof report.status !== 'string' || !markdown) {
    core.setFailed('報告が想定の形でない。Issue は触らない。');
    return null;
  }
  const { data } = await github.rest.issues.listForRepo({ ...target, state: 'open', labels: LABEL, per_page: 20 });
  // 同じラベルが付いた別の Issue や PR（ほかの監視が作った物も）を書き換えない。
  const issue = data.find(i => !i.pull_request && i.user?.login === 'github-actions[bot]' && MARKER.test(i.body ?? ''));
  const before = MARKER.exec(issue?.body ?? '')?.[1], mark = Buffer.from(alertKey(report, unmark(before))).toString('base64');
  const stamp = `_[index-status.yml](${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}) が自動で書き換えた。読み方と止め方は [docs/ops/index-status.md](${context.serverUrl}/${owner}/${repo}/blob/main/docs/ops/index-status.md)_`;
  // 切り詰めるのは本文だけ。目印は最後に足すので消えない。
  const body = `${markdown.slice(0, 55_000)}\n${stamp}\n<!-- index-status ${mark} -->`;

  if (!issue) {
    try { await github.rest.issues.getLabel({ ...target, name: LABEL }); }
    catch { await github.rest.issues.createLabel({ ...target, name: LABEL, color: '0E8A16', description: '検索の登録状態（毎日書き換わる・件数だけ）' }); }
    const { data: created } = await github.rest.issues.create({ ...target, labels: [LABEL], title: TITLE, body });
    core.notice(`#${created.number} を作成`);
    return { number: created.number, commented: false };
  }
  // コメント（＝通知）は、人の確認が要ることが変わった日だけ。先に送る。本文の目印を先に進めると、送れなかった知らせが二度と出ない。
  const changed = before !== mark;
  if (changed) {
    const text = alertText(report);
    await github.rest.issues.createComment({ ...target, issue_number: issue.number,
      body: `${text ? `確認が要ることが変わりました。\n\n${text}` : '今は、確認が要る知らせはありません（前に知らせたページが戻った、という意味ではありません）。'}\n\n${stamp}` });
  }
  await github.rest.issues.update({ ...target, issue_number: issue.number, body });
  core.notice(`#${issue.number} を更新${changed ? '（変化あり）' : ''}`);
  return { number: issue.number, commented: changed };
}
