/**
 * Cron HealthのIssueを閉じる前に、記録した故障の復旧を確認する。
 * 28hの新規検知窓から消えたことは復旧ではない。
 * Issue本文と、この監視自身（github-actions[bot]）の追記にある失敗一覧から同一リポジトリのrunだけを読み、
 * 対象workflowの最新run（run_number順）がcompleted/successなら閉じられる。
 * API失敗・不完全な一覧・対象不明は未確認。ここではIssueを書き換えない。
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SCHEDULE_EXPECTATIONS, silenceRefs, silenceMarker, selftest as silenceSelftest } from './cron-silence.mjs';

const integer = x => Number.isSafeInteger(x) && x > 0;
const unknown = why => ({ confirmed: false, why, evidence: [] });
// 公開リポジトリのIssueには誰でも追記できる。追跡の記録（失敗run・起動欠落の隠しマーカー）として
// 読むのは cron-health.yml が GITHUB_TOKEN で書いた追記だけ。`[bot]` 付きのloginはGitHub Appにしか
// 取れないので第三者は名乗れない。他人の追記は、追跡対象にも「未確認」の理由にもしない。
const MONITOR_LOGIN = 'github-actions[bot]';
const monitorComment = c => c.user?.login === MONITOR_LOGIN && c.user.type === 'Bot';

export function failureRefs(bodies, owner, repo) {
  const refs = new Set();
  for (const body of bodies) {
    for (const line of body.split('\n')) {
      // 監視自身のrunを指すフッターや無関係なリンクを故障に混ぜない。
      const match = line.match(/^\s*-\s+.+ JST — (https:\/\/github\.com\/[^\s]+)\s*$/);
      if (!match) continue;
      const url = new URL(match[1]);
      const parts = url.pathname.split('/');
      if (parts[1]?.toLowerCase() !== owner.toLowerCase() || parts[2]?.toLowerCase() !== repo.toLowerCase()
        || parts[3] !== 'actions' || parts[4] !== 'runs' || !/^\d+$/.test(parts[5] ?? '')
        || parts.length !== 6 || url.search || url.hash) continue;
      const id = Number(parts[5]);
      if (integer(id)) refs.add(id);
    }
  }
  return [...refs];
}

async function pages(read, select, { perPage, maxPages }) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const response = await read({ page, per_page: perPage });
    const rows = select(response.data);
    if (!Array.isArray(rows)) throw new Error('malformed response');
    all.push(...rows);
    if (rows.length < perPage) return all;
  }
  throw new Error('incomplete pagination');
}

function validRun(run, now) {
  return integer(run?.id) && integer(run.workflow_id) && integer(run.run_number)
    && run.event === 'schedule' && Number.isFinite(Date.parse(run.created_at))
    && Date.parse(run.created_at) <= now;
}

export async function confirmCronRecovery({ github, owner, repo, issue, now = Date.now(),
  perPage = 100, maxPages = 5, initialAttemptOnly = false }) {
  if (!integer(issue?.number) || issue.pull_request || typeof issue.body !== 'string' || !Number.isFinite(now)
    || !integer(perPage) || perPage > 100 || !integer(maxPages) || maxPages > 5) return unknown('追跡するIssueまたは取得上限が不正');
  try {
    const comments = await pages(p => github.rest.issues.listComments({ owner, repo, issue_number: issue.number, ...p }),
      data => data, { perPage, maxPages });
    // 作者を読めない追記は、監視自身の記録を黙って捨てうるので未確認にする（null は削除済みの作者）。監視の名前
    // （[bot] の付く名前は bot しか持てない）なのに型が Bot でない応答も、読めないものとして扱う（2026-10-27 点検）。
    if (comments.some(c => typeof c?.body !== 'string' || (c.user !== null && typeof c.user?.login !== 'string')
      || (c.user?.login === MONITOR_LOGIN && c.user.type !== 'Bot'))) {
      return unknown('Issueの追記を読み取れない');
    }
    const bodies = [issue.body, ...comments.filter(monitorComment).map(c => c.body)];
    const refs = failureRefs(bodies, owner, repo);
    const silences = silenceRefs(bodies, owner, repo, now);
    if (!refs.length && !silences.length) return unknown('故障の参照が無い');
    if (silences.length > 50) return unknown('起動欠落の参照が50件の取得上限を超える');
    // statusで絞らない。成功後のfailure/cancelled/queuedを読み落とさない。
    const listScheduled = async (workflow_id, since) => {
      const runs = await pages(p => github.rest.actions.listWorkflowRuns({ owner, repo, workflow_id,
        event: 'schedule', created: `>=${since}`, ...p }), data => data?.workflow_runs, { perPage, maxPages });
      return !runs.length || runs.some(r => !validRun(r, now) || r.workflow_id !== workflow_id) ? null : runs;
    };
    // 故障runを1件ずつ引くと、Issueが開いている日数に比例して取得が増える。以前は参照の
    // 件数そのものを50件で切っていたので、毎日追記されるIssueは全workflowが回復しても
    // 永久に閉じられなくなった（#2008 は 2026-10-14 時点で34件・1日3〜5件ずつ増えていた）。
    // workflowごとに定期実行の一覧を1回読み、そこに現れた故障runをまとめて照合する。
    // 個別に引くのは、まだどの一覧にも現れていないrunだけ。上限はその個別取得に掛ける。
    const pending = new Set(refs);
    const workflows = new Map();
    let fetched = 0;
    for (const id of [...refs].sort((a, b) => a - b)) {
      if (!pending.has(id)) continue;
      if (++fetched > 50) return unknown('故障runの個別取得が50件の上限を超える');
      const { data: run } = await github.rest.actions.getWorkflowRun({ owner, repo, run_id: id });
      if (!validRun(run, now) || run.id !== id) return unknown(`故障run ${id} の対象を確認できない`);
      const known = workflows.get(run.workflow_id);
      // run IDの昇順は作成順と一致するとは限らない。読んだ一覧より前に作られたrunだけを
      // 一覧を広げて読み直す。一覧の範囲内なのに現れなかったrunは、一覧が不完全とみなす。
      if (known && Date.parse(run.created_at) >= Date.parse(known.since)) return unknown(`workflow ${run.workflow_id} の一覧が故障runを覆っていない`);
      if (!known && workflows.size >= 20) return unknown('追跡するworkflowが20件の取得上限を超える');
      const runs = await listScheduled(run.workflow_id, run.created_at);
      if (!runs) return unknown(`workflow ${run.workflow_id} の実行一覧が不明`);
      const entry = { since: run.created_at, runs, refs: [...(known?.refs ?? [])] };
      for (const r of runs) if (pending.delete(r.id)) entry.refs.push(r.id);
      if (!entry.refs.includes(id) || entry.refs.some(ref => !runs.some(r => r.id === ref))) {
        return unknown(`workflow ${run.workflow_id} の一覧が故障runを覆っていない`);
      }
      // 個別取得と一覧で同じrunの番号が食い違うなら、どちらかの応答を信用できない。
      if (runs.find(r => r.id === id).run_number !== run.run_number) return unknown(`故障run ${id} の番号が一覧と食い違う`);
      workflows.set(run.workflow_id, entry);
    }
    for (const silence of silences) {
      const { data: workflow } = await github.rest.actions.getWorkflow({ owner, repo, workflow_id: silence.workflow_id });
      if (workflow?.id !== silence.workflow_id || workflow.path !== silence.workflow_path
        || workflow.state !== 'active') return unknown('起動欠落のworkflowを確認できない');
      let entry = workflows.get(workflow.id);
      if (!entry) {
        if (workflows.size >= 20) return unknown('追跡するworkflowが20件の取得上限を超える');
        const runs = await listScheduled(workflow.id, silence.observed_at);
        if (!runs) return unknown(`workflow ${workflow.id} の実行一覧が不明`);
        entry = { since: silence.observed_at, runs, refs: [] };
        workflows.set(workflow.id, entry);
      }
      entry.not_before = Math.max(entry.not_before ?? 0, Date.parse(silence.observed_at));
    }
    const evidence = [];
    for (const [workflow_id, { runs, not_before }] of workflows) {
      // 全ページを読んでrun_numberで選ぶため、APIの並び順に依存しない。記録した故障runは
      // すべてこの一覧に含まれている（上で確認済み）ので、最新は必ず故障runより新しい。
      const latest = runs.reduce((a, b) => a.run_number > b.run_number ? a : b);
      if (latest.status !== 'completed' || latest.conclusion !== 'success'
        || (initialAttemptOnly && latest.run_attempt !== 1)
        || Date.parse(latest.created_at) < (not_before ?? 0)) {
        return unknown(`workflow ${workflow_id} の最新定期実行 ${latest.id} は成功を確認できない`);
      }
      evidence.push({ workflow_id, run_id: latest.id, run_number: latest.run_number,
        run_attempt: latest.run_attempt ?? null, url: `https://github.com/${owner}/${repo}/actions/runs/${latest.id}` });
    }
    return { confirmed: evidence.length > 0, why: '追跡中の全workflowで最新の定期実行が成功', evidence };
  } catch (error) {
    return unknown(`復旧確認の取得が未完了（API status: ${Number.isInteger(error?.status) ? error.status : '不明'}）`);
  }
}

// A frequent recovery check should wake Act only while an actual issue closure
// remains absent from its ledger. Read failure is not a closure.
export async function cronRecoveryIntakeDecision({ github, owner, repo, ledger }) {
  if (!Array.isArray(ledger?.actions)) return { needed: false, reason: 'invalid_ledger' };
  const ids = [...new Set(ledger.actions.filter(a => a.source === 'health' && a.state !== 'done'
    && a.close_check?.kind === 'issue_closed').map(a => a.close_check.params?.issue))];
  if (ids.length > 50 || ids.some(id => !integer(id))) return { needed: false, reason: 'invalid_targets' };
  try {
    const closed = [];
    for (const issue_number of ids) {
      const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number });
      if (issue?.number !== issue_number || issue.pull_request || !['open', 'closed'].includes(issue.state)
        || !Array.isArray(issue.labels)) return { needed: false, reason: 'unknown_issue' };
      if (issue.state === 'closed' && issue.labels.some(l => (typeof l === 'string' ? l : l?.name) === 'ops/cron-failure')) closed.push(issue_number);
    }
    return { needed: closed.length > 0, issues: closed, reason: closed.length ? 'closure_not_in_ledger' : 'unchanged' };
  } catch {
    return { needed: false, reason: 'read_failed' };
  }
}

export async function selftest() {
  const errors = await silenceSelftest();
  const check = (yes, message) => { if (!yes) errors.push(message); };
  const healthAction = { source: 'health', state: 'open', close_check: { kind: 'issue_closed', params: { issue: 7 } } };
  for (const [state, actionState, expected] of [['open', 'open', false], ['closed', 'open', true], ['closed', 'done', false]]) {
    const decision = await cronRecoveryIntakeDecision({ owner: 'o', repo: 'r', ledger: { actions: [{ ...healthAction, state: actionState }] },
      github: { rest: { issues: { get: async () => ({ data: { number: 7, state, labels: [{ name: 'ops/cron-failure' }] } }) } } } });
    check(decision.needed === expected, 'Cron復旧の台帳差分とAct起動が一致しない');
  }
  for (const response of [null, { number: 8, state: 'closed', labels: ['ops/cron-failure'] },
    { number: 7, state: 'closed', labels: ['ops/autopilot-stale'] },
    { number: 7, state: 'closed', labels: ['ops/cron-failure'], pull_request: {} }]) {
    const decision = await cronRecoveryIntakeDecision({ owner: 'o', repo: 'r', ledger: { actions: [healthAction] },
      github: { rest: { issues: { get: async () => { if (!response) throw new Error('API'); return { data: response }; } } } } });
    check(!decision.needed, '不明・別Issue・別監視・PRでActを起動した');
  }
  const actWorkflow = fs.readFileSync(new URL('../../.github/workflows/autopilot-act.yml', import.meta.url), 'utf8');
  const intakeJob = actWorkflow.split('  cron-recovery-intake:\n')[1]?.split('\n  act:')[0];
  const intakeSource = intakeJob?.split('          script: |\n')[1]?.split('\n').map(s => s.replace(/^            /, '')).join('\n');
  const actExpression = actWorkflow.split('\n  act:\n')[1]?.match(/    if: >-\n((?: {6,}.+\n)+)/)?.[1]?.trim();
  check(Boolean(intakeSource && actExpression) && actWorkflow.includes('needs: [routine-intake, cron-recovery-intake]'),
    'Cron復旧の差分gateがActに接続されていない');
  if (intakeSource && actExpression) {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const execute = new AsyncFunction('github', 'core', 'context', 'process', 'require', intakeSource);
    for (const [state, conclusion, expected] of [['open', 'success', 'false'], ['closed', 'success', 'true'],
      ['closed', 'skipped', 'false'], ['closed', 'failure', 'false']]) {
      const outputs = {};
      await execute({ rest: { issues: { get: async () => ({ data: { number: 7, state, labels: ['ops/cron-failure'] } }) } } },
        { setOutput: (key, value) => { outputs[key] = value; }, notice() {} },
        { repo: { owner: 'o', repo: 'r' }, payload: { repository: { default_branch: 'main' },
          workflow_run: { conclusion, head_branch: 'main', head_repository: { full_name: 'o/r' } } } },
        { env: { GITHUB_WORKSPACE: fileURLToPath(new URL('../../', import.meta.url)) } },
        () => ({ readFileSync: () => JSON.stringify({ actions: [healthAction] }) }));
      check(outputs.needed === expected, '実workflowがCron状態差分または上流の結論を無視した');
    }
    const admitAct = new Function('needs', 'github', 'always', 'cancelled', 'startsWith',
      `return Boolean(${actExpression.replace(/needs\.([a-z-]+)/g, 'needs["$1"]')})`);
    for (const [result, needed, expected] of [['success', 'true', true], ['success', 'false', false],
      ['failure', undefined, false], ['skipped', undefined, true]]) {
      const needs = { 'routine-intake': { result: 'skipped' }, 'cron-recovery-intake': { result, outputs: { needed } } };
      check(admitAct(needs, { event_name: 'workflow_run' }, () => true, () => false, () => false) === expected,
        'Actの実条件式が未変更・読取失敗・従来経路を誤判定した');
    }
  }
  const line = id => `  - 2026/9/1 7:00:00 JST — https://github.com/o/r/actions/runs/${id}`;
  const by = user => body => ({ body, user });
  const monitor = by({ login: MONITOR_LOGIN, type: 'Bot' });
  const outsider = by({ login: 'someone', type: 'User' });
  const run = (id, number, extra = {}) => ({ id, run_number: number, workflow_id: 10, event: 'schedule',
    created_at: '2026-09-01T00:00:00Z', status: 'completed', conclusion: 'failure', run_attempt: 1, ...extra });
  const failed = run(101, 1); const recovered = run(102, 2, { conclusion: 'success', created_at: '2026-09-02T00:00:00Z' });
  function fixture({ recent = [recovered, failed], comments = [], failRead = null, original = failed,
    body = line(101), perPage = 100, maxPages = 5 } = {}) {
    const reads = [];
    const github = { rest: { issues: { listComments: async p => {
      reads.push(p); if (failRead === 'comments') throw Object.assign(new Error(), { status: 403 });
      return { data: comments.slice((p.page - 1) * p.per_page, p.page * p.per_page) };
    } }, actions: {
      getWorkflowRun: async p => {
        if (failRead === 'run') throw Object.assign(new Error(), { status: 404 });
        return { data: p.run_id === 101 ? original : run(p.run_id, 1, { workflow_id: 20 }) };
      },
      getWorkflow: async p => ({ data: { id: p.workflow_id, path: '.github/workflows/decision-monitor.yml', state: 'active' } }),
      listWorkflowRuns: async p => {
        reads.push(p); if (failRead === 'latest') throw new Error('network');
        const list = recent.filter(r => r.workflow_id === p.workflow_id && (!p.status || r.conclusion === p.status));
        return { data: { workflow_runs: list.slice((p.page - 1) * p.per_page, p.page * p.per_page) } };
      },
    } } };
    return { github, reads, args: { github, owner: 'o', repo: 'r', issue: { number: 1, body },
      now: Date.parse('2026-09-04T00:00:00Z'), perPage, maxPages } };
  }
  const test = async (options, expected, why) => {
    const f = fixture(options); const result = await confirmCronRecovery(f.args);
    check(result.confirmed === expected, why); return { ...f, result };
  };
  await test({}, true, '故障後の最新successで閉じられない');
  await test({ recent: [failed] }, false, '24hより古い故障を成功なしで閉じた');
  await test({ recent: [] }, false, '空一覧で閉じた');
  await test({ recent: [recovered] }, false, '故障を覆わない不完全な一覧で閉じた');
  for (const conclusion of ['failure', 'cancelled', 'timed_out', 'skipped', null]) {
    await test({ recent: [recovered, failed, run(103, 3, { conclusion })] }, false, `最新${conclusion}の前にあるsuccessで閉じた`);
  }
  await test({ recent: [recovered, failed, run(103, 3, { status: 'in_progress', conclusion: 'success' })] }, false, '実行中に閉じた');
  await test({ recent: [recovered, failed, run(103, 3, { event: 'workflow_dispatch', conclusion: 'success' })] }, false, '手動実行を定期実行の復旧にした');
  await test({ recent: [run(100, 0, { conclusion: 'success' }), failed] }, false, '不正なrun番号を見逃した');
  await test({ original: { ...failed, id: 999 } }, false, '異なるrun IDの応答を受け入れた');
  await test({ recent: [{ ...recovered, created_at: '2099-01-01T00:00:00Z' }, failed] }, false, '未来の成功を受け入れた');
  for (const failRead of ['comments', 'run', 'latest']) await test({ failRead }, false, `${failRead}の取得失敗で閉じた`);
  await test({ body: '故障の参照不明' }, false, '追跡対象不明で閉じた');
  await test({ body: line(101).replace('/o/r/', '/other/r/') }, false, '別リポジトリの参照で閉じた');
  check(failureRefs([line(101), line(101), '_[cron-health.yml](https://github.com/o/r/actions/runs/999)_'], 'o', 'r').join(',') === '101', '重複または監視自身のURLを故障に数えた');
  const paged = await test({ body: '', comments: [monitor('comment'), monitor(line(101))], perPage: 1 }, true, '2ページ目の追記や実行を読めない');
  check(paged.reads.some(p => p.page === 2 && p.workflow_id === 10), '実行一覧の2ページ目を読まない');
  check(paged.reads.filter(p => p.workflow_id).every(p => !('status' in p)), '最新実行をstatusで絞り込んだ');
  await test({ perPage: 1, maxPages: 1 }, false, '実行一覧のページ上限を正常扱いした');
  await test({ original: { ...failed, conclusion: 'success', run_attempt: 2 },
    recent: [{ ...failed, conclusion: 'success', run_attempt: 2 }], perPage: 1, maxPages: 1 }, false, '成功が見えていても未完の一覧では閉じない');
  await test({ comments: [monitor(line(101))], perPage: 1, maxPages: 1 }, false, '追記のページ上限を正常扱いした');
  await test({ comments: [{}] }, false, '不正な追記を無視して閉じた');
  await test({ comments: [{ body: line(101) }] }, false, '作者を読めない追記を無視して閉じた');
  await test({ body: line(101), comments: [monitor(line(201))], recent: [failed, recovered, run(201, 1, { workflow_id: 20 })] }, false, '追記で増えた別workflowの故障を忘れた');
  await test({ comments: [monitor('<!-- cron-silence {"owner":"x"} -->')] }, false, '監視自身の不正な起動欠落の記録を無視して閉じた');
  // 第三者の追記（隠しHTMLコメントを含む）は、閉鎖を止める理由にも追跡対象にもならない。
  await test({ comments: [outsider('+1\n<!-- cron-silence {"owner":"x"} -->')] }, true, '第三者の隠し起動欠落マーカーで閉鎖を止めた');
  await test({ comments: [outsider(`+1\n<!--\n${line(201)}\n-->`)], recent: [failed, recovered, run(201, 1, { workflow_id: 20 })] },
    true, '第三者の追記にある故障runを追跡した');
  // 監視の名前で型が Bot でない作者は、読めない応答として未確認（閉じない側）。
  for (const user of [{ login: MONITOR_LOGIN, type: 'User' }, { login: MONITOR_LOGIN }]) {
    await test({ comments: [by(user)(`<!-- cron-silence {"owner":"x"} -->\n${line(201)}`)],
      recent: [failed, recovered, run(201, 1, { workflow_id: 20 })] }, false, `監視の名前で型の読めない作者（${user.type ?? '型なし'}）の追記を読み飛ばして閉じた`);
  }
  for (const user of [{ login: 'github-actions', type: 'User' },
    { login: 'github-actions', type: 'Bot' }, { login: 'other[bot]', type: 'Bot' }, null]) {
    await test({ comments: [by(user)(`<!-- cron-silence {"owner":"x"} -->\n${line(201)}`)],
      recent: [failed, recovered, run(201, 1, { workflow_id: 20 })] }, true, `監視以外の作者（${user?.login ?? 'null'}）の追記を記録として読んだ`);
  }
  await test({ original: { ...failed, conclusion: 'success', run_attempt: 2 }, recent: [{ ...failed, conclusion: 'success', run_attempt: 2 }] }, true, '同じrunの成功した再試行を確認できない');
  await test({ original: { ...failed, conclusion: 'success', run_attempt: 2 },
    recent: [{ ...failed, conclusion: 'success', run_attempt: 2 }, run(103, 3)] }, false, '古い成功した再試行で新しい故障を隠した');

  // 2026-10-14: 参照の件数で切ると、毎日追記されるIssueは回復しても閉じられなくなる。
  // 一覧は created の下限を守る検体で読み、個別取得の回数も数える。
  const hourly = (workflow_id, base, count, from = '2026-09-01T00:00:00Z') => Array.from({ length: count },
    (_, i) => run(base + i, i + 1, { workflow_id, created_at: new Date(Date.parse(from) + i * 3600e3).toISOString() }));
  async function bulk(recentRuns, refIds, single = {}, relisted = list => list) {
    const fetches = []; const lists = {};
    const github = { rest: { issues: { listComments: async () => ({ data: [] }) }, actions: {
      getWorkflowRun: async p => { fetches.push(p.run_id); return { data: single[p.run_id] ?? recentRuns.find(r => r.id === p.run_id) ?? null }; },
      listWorkflowRuns: async p => {
        const since = Date.parse(p.created.slice(2));
        const list = recentRuns.filter(r => r.workflow_id === p.workflow_id && Date.parse(r.created_at) >= since);
        const shown = (lists[p.workflow_id] = (lists[p.workflow_id] ?? 0) + (p.page === 1)) > 1 ? relisted(list) : list;
        return { data: { workflow_runs: shown.slice((p.page - 1) * p.per_page, p.page * p.per_page) } };
      },
    } } };
    const result = await confirmCronRecovery({ github, owner: 'o', repo: 'r', now: Date.parse('2026-09-04T00:00:00Z'),
      issue: { number: 1, body: refIds.map(line).join('\n') } });
    return { result, fetches };
  }
  const sixty = hourly(10, 1000, 60);
  const sixtyOk = [...sixty, run(1060, 61, { created_at: '2026-09-03T13:00:00Z', conclusion: 'success' })];
  const many = await bulk(sixtyOk, sixty.map(r => r.id));
  check(many.result.confirmed === true, '50件を超える故障の参照で、回復したworkflowを閉じられない');
  check(many.fetches.length === 1, '一覧に現れた故障runまで1件ずつ取得した');
  check((await bulk([...sixty, run(1060, 61, { created_at: '2026-09-03T13:00:00Z' })], sixty.map(r => r.id))).result.confirmed === false,
    '50件を超える参照で最新の失敗を見逃した');
  const thirty = hourly(20, 2000, 30, '2026-09-01T00:30:00Z');
  const twoOk = [...sixtyOk, ...thirty, run(2030, 31, { workflow_id: 20, created_at: '2026-09-03T14:00:00Z', conclusion: 'success' })];
  const two = await bulk(twoOk, [...sixty, ...thirty].map(r => r.id));
  check(two.result.confirmed === true && two.fetches.length === 2, '2つのworkflowの故障をworkflowごとに照合できない');
  check((await bulk([...sixtyOk, ...thirty], [...sixty, ...thirty].map(r => r.id))).result.confirmed === false,
    '片方のworkflowの未回復を、もう片方の回復で隠した');
  // run IDの小さいrunが後に作られていても、先に読んだ一覧の外にある故障を取りこぼさない。
  const late = run(3000, 2, { workflow_id: 30, created_at: '2026-09-02T00:00:00Z' });
  const early = run(3001, 1, { workflow_id: 30, created_at: '2026-09-01T00:00:00Z' });
  const relisted = await bulk([late, early, run(3002, 3, { workflow_id: 30, created_at: '2026-09-03T00:00:00Z', conclusion: 'success' })], [3000, 3001]);
  check(relisted.result.confirmed === true && relisted.fetches.length === 2, '作成順とID順が逆の故障で一覧を読み直さない');
  const recovered30 = run(3002, 3, { workflow_id: 30, created_at: '2026-09-03T00:00:00Z', conclusion: 'success' });
  check((await bulk([late, recovered30, run(3003, 1, { workflow_id: 31, created_at: '2026-09-02T12:00:00Z' })], [3000, 3003]))
    .result.confirmed === false, '別workflowの未回復の故障を見逃した');
  check((await bulk([early, recovered30], [3001, 3004], { 3004: run(3004, 2, { workflow_id: 30, created_at: '2026-09-02T00:00:00Z' }) }))
    .result.confirmed === false, '読んだ一覧の範囲内に現れない故障runを無視して閉じた');
  check((await bulk([early, recovered30], [3001], { 3001: { ...early, run_number: 9 } })).result.confirmed === false,
    '個別取得と一覧で番号が食い違うrunを受け入れた');
  check((await bulk([late, early, recovered30], [3000, 3001], {}, list => list.filter(r => r.id !== 3000))).result.confirmed === false,
    '読み直した一覧から先に照合した故障runが消えても閉じた');
  // 一覧に先回りされない故障run（作成順がID順と逆）が続くと、個別取得の上限に当たる
  const reversed = Array.from({ length: 51 }, (_, i) => run(5000 + i, 51 - i,
    { workflow_id: 50, created_at: new Date(Date.parse('2026-09-03T00:00:00Z') - i * 3600e3).toISOString() }));
  const reversedOk = [...reversed, run(5100, 52, { workflow_id: 50, created_at: '2026-09-03T12:00:00Z', conclusion: 'success' })];
  check((await bulk(reversedOk, reversed.map(r => r.id))).result.confirmed === false, '個別取得の上限を超えても閉じた');
  check((await bulk(reversedOk, reversed.slice(0, 50).map(r => r.id))).result.confirmed === true, '個別取得が上限内なのに閉じられない');
  const twentyOne = Array.from({ length: 21 }, (_, i) => run(4000 + i, 1, { workflow_id: 100 + i, conclusion: 'success' }));
  check((await bulk(twentyOne, twentyOne.map(r => r.id))).result.confirmed === false, '20件を超えるworkflowを追跡した');

  const silentAt = '2026-09-02T12:00:00Z';
  const marker = silenceMarker({ workflow_id: 10, workflow_path: '.github/workflows/decision-monitor.yml',
    observed_at: silentAt }, 'o', 'r', 'workflow_dispatch');
  const resumed = run(104, 4, { created_at: '2026-09-03T00:00:00Z', conclusion: 'success' });
  await test({ body: marker, recent: [] }, false, '起動欠落の空一覧を回復にした');
  await test({ body: marker, recent: [recovered] }, false, '起動欠落の観測前の成功で閉じた');
  await test({ body: marker, recent: [resumed] }, true, '起動再開後の成功を確認できない');
  await test({ body: marker, recent: [{ ...resumed, event: 'workflow_run' }] }, false, 'マージ後の実行で定期起動の欠落を閉じた');
  await test({ body: marker, recent: [{ ...resumed, event: 'workflow_dispatch' }] }, false, '手動実行で定期起動の欠落を閉じた');
  await test({ body: marker, recent: [{ ...resumed, status: 'queued', conclusion: null }] }, false, '起動再開だけで回復にした');
  await test({ body: marker, recent: [resumed, run(105, 5)] }, false, '再開後の最新失敗を無視した');
  await test({ body: line(101), comments: [monitor(marker)], recent: [failed, recovered] }, false, '追記の起動欠落を無視した');
  await test({ body: line(101), comments: [monitor(marker)], recent: [failed, recovered, resumed] }, true, '既存故障と起動欠落の両方の回復を確認できない');
  await test({ body: marker, comments: [monitor(marker.replace(silentAt, '2026-09-03T12:00:00Z'))], recent: [resumed] }, false, '新しい起動欠落を古い成功で閉じた');
  const wrongBinding = fixture({ body: marker, recent: [resumed] });
  wrongBinding.github.rest.actions.getWorkflow = async () => ({ data: { id: 999, path: '.github/workflows/decision-monitor.yml', state: 'active' } });
  check(!(await confirmCronRecovery(wrongBinding.args)).confirmed, '異なるworkflowの起動を回復にした');

  // 実際のworkflowのscriptを実行する。GitHubへの読み書きだけを検体へ差し替える。
  // helper単体が正しくても、呼び出し側がconfirmedを無視すれば故障を閉じてしまう。
  const workflow = fs.readFileSync(new URL('../../.github/workflows/cron-health.yml', import.meta.url), 'utf8');
  const trigger = workflow.match(/    if: >-\n((?: {6,}.+\n)+)/)?.[1]?.trim();
  check(workflow.includes('workflows: ["Decision Monitor"]') && workflow.includes('types: [completed]')
    && Boolean(trigger), '定期成功による復旧確認の起動が接続されていない');
  if (trigger) {
    // Exercise the actual job expression, not a second copy of the condition.
    const admitted = new Function('github', `return Boolean(${trigger})`);
    const github = { event_name: 'workflow_run', repository: 'o/r', event: { repository: { default_branch: 'main' },
      workflow_run: { event: 'schedule', run_attempt: 1, conclusion: 'success', head_branch: 'main', head_repository: { full_name: 'o/r' } } } };
    check(admitted(github), '同一リポジトリの定期成功が復旧確認を起動しない');
    for (const change of [{ event: 'workflow_dispatch' }, { event: 'workflow_run' }, { conclusion: 'failure' },
      { conclusion: null }, { run_attempt: 2 }, { run_attempt: null }, { run_attempt: undefined }, { head_branch: 'feature' }, { head_repository: { full_name: 'fork/r' } }]) {
      check(!admitted({ ...github, event: { ...github.event, workflow_run: { ...github.event.workflow_run, ...change } } }),
        '手動・マージ・失敗・別headを定期成功の起動とした');
    }
    for (const event_name of ['schedule', 'workflow_dispatch']) {
      check(admitted({ event_name }), '従来の監視起動を止めた');
    }
  }
  // script の段だけを取り出す。字下げが浅くなった行から先は、別のジョブの定義。
  const block = workflow.split('          script: |\n')[1]?.split('\n') ?? [];
  const end = block.findIndex(s => s.trim() && !s.startsWith('            '));
  const source = block.slice(0, end < 0 ? block.length : end).map(s => s.slice(12)).join('\n');
  check(Boolean(source?.includes('confirmCronRecovery')), 'workflowから復旧確認が切断されている');
  // MONITOR_LOGIN は github-script の既定トークン（GITHUB_TOKEN）の名義。差し替えると監視自身の追記を読まなくなる。
  check(!/^\s*github-token:/m.test(workflow), 'cron-health.ymlのトークンを差し替えた（追記の作者がMONITOR_LOGINと一致しない）');
  if (source) {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const execute = new AsyncFunction('github', 'core', 'context', 'process', 'Date', source);
    const frozenNow = Date.parse('2026-09-04T00:00:00Z');
    class Clock extends Date { constructor(value = frozenNow) { super(value); } static now() { return frozenNow; } }
    async function workflowCase(options, { open = true, pullRequest = false, incomplete = false,
      silent = false, silentWorkflow = null, unavailableLiveness = false, eventName = 'workflow_dispatch', newFailure = null, jobs = null } = {}) {
      const f = fixture(options); const writes = [];
      Object.assign(f.github.rest.issues, {
        listForRepo: async () => ({ data: open ? [{ ...f.args.issue, state: 'open', ...(pullRequest ? { pull_request: {} } : {}) }] : [] }),
        createComment: async p => { writes.push({ kind: 'comment', ...p }); },
        update: async p => { writes.push({ kind: 'update', ...p }); },
        getLabel: async () => ({}),
        create: async p => { writes.push({ kind: 'create', ...p }); return { data: { number: 2 } }; },
      });
      const readRuns = f.github.rest.actions.listWorkflowRuns;
      f.github.rest.repos = { get: async () => ({ data: { default_branch: 'main' } }) };
      // Every registered schedule, in registration order (ids 30, 31, …), so adding one cannot
      // fall through to a fabricated workflow. Index 1 stays the daily main-daily-validation case.
      const livenessWorkflows = SCHEDULE_EXPECTATIONS.map((policy, index) => ({ id: 30 + index,
        name: policy.path.split('/').at(-1), path: policy.path }));
      f.github.rest.actions.getWorkflow = async p => ({ data: { ...(livenessWorkflows.find(w => w.id === p.workflow_id
        || w.path.split('/').at(-1) === p.workflow_id) ?? { ...livenessWorkflows[0], id: p.workflow_id }),
        state: 'active', created_at: '2026-08-01T00:00:00Z' } });
      f.github.rest.actions.listWorkflowRuns = async p => {
        if (!livenessWorkflows.some(w => w.id === p.workflow_id)) return readRuns(p);
        if (unavailableLiveness) throw new Error('403');
        const rows = silent || silentWorkflow === p.workflow_id ? [] : [run(p.workflow_id * 10 + 1, 1, { workflow_id: p.workflow_id, head_branch: 'main',
          created_at: '2026-09-03T23:59:00Z', conclusion: 'success' })];
        return { data: { total_count: rows.length, workflow_runs: rows } };
      };
      f.github.rest.actions.listWorkflowRunsForRepo = async p => ({ data: { workflow_runs: incomplete ? Array(100).fill(failed)
        : newFailure && p.status === newFailure.conclusion ? [newFailure] : [] } });
      f.github.rest.actions.listJobsForWorkflowRun = async () => {
        if (!jobs) throw Object.assign(new Error('internal detail'), { status: 403 });
        return { data: { total_count: jobs.length, jobs } };
      };
      const summary = { addHeading() { return this; }, addRaw() { return this; }, async write() {} };
      let error = null;
      try {
        await execute(f.github, { notice() {}, warning() {}, summary },
          { repo: { owner: 'o', repo: 'r' }, serverUrl: 'https://github.com', runId: 999, eventName },
          { env: { GITHUB_WORKSPACE: fileURLToPath(new URL('../../', import.meta.url)) } }, Clock);
      } catch (e) { error = e; }
      return { writes, error };
    }
    const expired = await workflowCase({ recent: [failed] });
    check(!expired.error && !expired.writes.some(w => w.kind === 'update')
      && expired.writes.some(w => w.body?.includes('未解決のまま')), '実workflowが24h外の故障を成功なしで閉じた');
    const successful = await workflowCase({});
    check(!successful.error && successful.writes.filter(w => w.kind === 'update' && w.state === 'closed').length === 1
      && successful.writes.some(w => w.body?.includes('/actions/runs/102 (completed/success)')), '実workflowが成功の証拠と閉鎖を接続していない');
    const outsiderMarker = await workflowCase({ comments: [outsider('+1\n<!-- cron-silence {"owner":"x"} -->')] }, { eventName: 'workflow_run' });
    check(!outsiderMarker.error && outsiderMarker.writes.some(w => w.kind === 'update' && w.state === 'closed'),
      '実workflowが第三者の隠しコメントで回復済みのIssueを閉じない');
    const unavailable = await workflowCase({ failRead: 'comments' });
    check(!unavailable.error && !unavailable.writes.some(w => w.kind === 'update'), '実workflowが取得失敗で閉じた');
    const healthy = await workflowCase({}, { open: false });
    check(!healthy.error && healthy.writes.length === 0, '故障もIssueも無い日に書き込んだ');
    // 失敗したジョブと段の名前を別の行に出す。復旧の判定が読む行（run の URL で終わる行）は変えない。
    const newFailure = { ...failed, name: 'Autopilot Act', path: '.github/workflows/autopilot-act.yml', html_url: 'https://github.com/o/r/actions/runs/101' };
    for (const [jobs, expected] of [
      [[{ name: 'act', conclusion: 'failure', steps: [{ name: 'ok', conclusion: 'success' }, { name: '台帳の`検査`\n@all', conclusion: 'failure' }] },
        { name: 'other', conclusion: 'skipped', steps: [] }], '    - 失敗した所: act → 台帳の 検査   all'],
      [[{ name: 'act', conclusion: 'cancelled', steps: [] }], '    - 失敗した所: act（cancelled）'],
      [null, '    - 失敗した所: ジョブ名を取得できない（API status: 403）'],
    ]) {
      const named = await workflowCase({}, { open: false, newFailure, jobs });
      const body = named.writes.find(w => w.kind === 'create')?.body ?? '';
      check(!named.error && body.split('\n').includes(expected), `失敗したジョブ名の行が違う: ${expected}`);
      check(JSON.stringify(failureRefs([body], 'o', 'r')) === '[101]' && !body.includes('internal detail'), 'ジョブ名の行が復旧の判定に混ざった、または例外の文を出した');
    }
    // ジョブの時間切れは、run では cancelled になる。failure だけを数えると、時間切れの回がどこにも出ない。
    for (const conclusion of ['cancelled', 'timed_out']) {
      const stopped = await workflowCase({}, { open: false, newFailure: { ...newFailure, conclusion }, jobs: [{ name: 'act', conclusion, steps: [] }] });
      check(!stopped.error && stopped.writes.some(w => w.kind === 'create' && w.body.includes(`act（${conclusion}）`)), `${conclusion} で終わった定期実行を見逃した`);
    }
    const pr = await workflowCase({}, { pullRequest: true });
    check(!pr.error && pr.writes.length === 0, '監視ラベル付きPRに書き込んだ');
    const partial = await workflowCase({}, { incomplete: true });
    check(partial.error?.message.includes('ページ上限') && partial.writes.length === 0, '実workflowが新規検知の不完全な一覧を受け入れた');
    const missing = await workflowCase({}, { open: false, silent: true });
    check(!missing.error && missing.writes.some(w => w.kind === 'create' && w.body.includes('<!-- cron-silence ')
      && w.body.includes('workflow_dispatch')), '実workflowが定期起動欠落のIssueと観測経路を保存しない');
    const missingDaily = await workflowCase({}, { open: false, silentWorkflow: 31 });
    check(!missingDaily.error && missingDaily.writes.some(w => w.kind === 'create'
      && w.body.includes('main-daily-validation.yml') && w.body.includes('"workflow_id":31')
      && !w.body.includes('"workflow_id":30')), '失敗履歴が無い日次起動欠落を実workflowが追跡しない');
    const stillMissing = await workflowCase({}, { silent: true });
    check(!stillMissing.error && !stillMissing.writes.some(w => w.state === 'closed')
      && stillMissing.writes.some(w => w.body?.includes('<!-- cron-silence ')), '既存故障の成功で現在の起動欠落を閉じた');
    const noRead = await workflowCase({}, { unavailableLiveness: true });
    check(Boolean(noRead.error) && noRead.writes.length === 0, '定期起動の観測不能を回復にした');
    const beforeResume = await workflowCase({ body: marker, recent: [recovered] });
    check(!beforeResume.error && !beforeResume.writes.some(w => w.state === 'closed'), '実workflowが欠落記録前の成功で閉じた');
    const afterResume = await workflowCase({ body: marker, recent: [resumed] });
    check(!afterResume.error && afterResume.writes.some(w => w.state === 'closed')
      && afterResume.writes.some(w => w.body?.includes('/actions/runs/104 (completed/success)')), '実workflowが再開後の成功と閉鎖を接続しない');
    const wakeup = await workflowCase({}, { eventName: 'workflow_run' });
    check(!wakeup.error && wakeup.writes.some(w => w.kind === 'update' && w.state === 'closed')
      && wakeup.writes.some(w => w.body?.includes('/actions/runs/102 (completed/success)')), '定期成功の起動が全対象の復旧確認と閉鎖を接続しない');
    for (const options of [{ open: false }, { open: false, silent: true }, { silent: true }]) {
      const result = await workflowCase({}, { ...options, eventName: 'workflow_run' });
      check(!result.error && result.writes.length === 0, '復旧専用の起動が新規通知または未回復の追記をした');
    }
    for (const options of [{ recent: [failed] }, { failRead: 'comments' },
      { recent: [failed, recovered, run(103, 3, { status: 'in_progress', conclusion: null })] },
      ...[2, null, undefined].map(run_attempt => ({ recent: [failed, { ...recovered, run_attempt }] })),
      { comments: [monitor(line(201))], recent: [failed, recovered, run(201, 1, { workflow_id: 20 }),
        run(202, 2, { workflow_id: 20, conclusion: 'success', run_attempt: 2 })] }]) {
      const result = await workflowCase(options, { eventName: 'workflow_run' });
      check(!result.error && result.writes.length === 0, '起動を根拠に失敗・読取不能・新しい未終了実行を無視して閉じた');
    }
  }
  return errors;
}
