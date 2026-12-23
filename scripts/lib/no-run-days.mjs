// 運転の無かった日を、証拠が全部そろったときだけ no_run として記帳する。
//
// 【なぜ要るか】台帳は「実行が無い日も no_run として1行書く」決まりだが、書き手がいなかった。
// reconcile-runs は実在する run しか写せない。2026-12-11 に obsidian-autopilot.yml が手動で
// 無効化されたあと run が0件になり、行が増えないまま鮮度の検査が毎朝落ちた（2026-12-13〜23）。
// 鮮度の検査は正しい —— 足りなかったのは記録のほう（2026-12-23 オーナー判断）。
//
// 【推測を書かない】1つでも確かめられなければその日は書かず、理由を返す。
// 「APIが読めない」「有効なのに run が無い」は、どちらも「止めていた」ではない。
// skipped_gate とも書かない: 判定も実行も行われていない。
import { retirementStatus } from '../check-routine-runs.mjs';
import { ARTICLE_ROUTE } from './article-route.mjs';
import { RECORD_FROM, automaticNoRunShape, compact, dayStart, nextDay } from './no-run-shape.mjs';

export const PRIMARY_WORKFLOW = 'obsidian-autopilot.yml';
const DAY = 864e5;
const iso = ms => new Date(ms).toISOString().replace('.000Z', 'Z');

/** 終わった日のうち、台帳に行が1つも無い日。当日は終わっていないので入れない。 */
export function unrecordedDays(runsDoc, today) {
  if (!Array.isArray(runsDoc?.runs)) return [];
  const known = new Set(runsDoc.runs.map(r => r.date_jst));
  const out = [];
  for (let day = RECORD_FROM; day < today; day = nextDay(day)) if (!known.has(day)) out.push(day);
  return out;
}

/**
 * GitHub 以外の**自動運転の**経路。1つでも「動いていない」と言えなければ理由を返す（null なら全部言えた）。
 *
 * Cloudflare の記事の経路は自動運転に数えない。オーナーが1本ごとに全文を読んで承認するので、その回の成否を
 * 自動運転の成績に混ぜない（結果はその経路の記録とメールにある）。動いているかどうかも、ここでは判定しない。
 * 行には「数えていない」と書き、その日の記事の PR があれば番号も書く。黙って「何も無かった日」にはしない。
 */
export function otherRoutesIdle({ routineDoc, stopDoc, now = Date.now() }) {
  const retired = retirementStatus(routineDoc, { now });
  if (!retired.valid) return 'Mac Codex と Claude の予約の退役の記録がそろわず、動かなかったと言えない';
  if (!stopDoc || typeof stopDoc.agents !== 'object' || stopDoc.agents === null) return '停止の台帳を読めない';
  return null;
}

/**
 * 記帳してよい日と、判定できなかった日。**GitHub を読めない回は null**（0件とは読まない）。
 * get は githubReader の形（endpoint → JSON、失敗は throw）。
 */
export async function observeNoRunDays({ runsDoc, routineDoc, stopDoc, today, now = Date.now(), get }) {
  const days = unrecordedDays(runsDoc, today);
  if (!days.length) return { rows: [], undetermined: [] };
  const all = reason => ({ rows: [], undetermined: days.map(date => ({ date, reason })) });
  const other = otherRoutesIdle({ routineDoc, stopDoc, now });
  if (other) return all(other);
  try {
    const workflow = await get(`/actions/workflows/${PRIMARY_WORKFLOW}`);
    if (workflow?.path !== `.github/workflows/${PRIMARY_WORKFLOW}`) throw Error('workflow identity');
    // updated_at は状態を変えた時刻で、ファイルの編集では動かない（2026-12-23 実測）。
    const since = Date.parse(workflow.updated_at);
    if (workflow.state !== 'disabled_manually') return all(`主系のワークフローは ${workflow.state}（手動で無効化された状態ではない）`);
    if (!Number.isFinite(since)) throw Error('workflow state time');
    const rows = [], undetermined = [];
    for (const date of days) {
      const from = dayStart(date), to = from + DAY - 1000;
      const skip = reason => undetermined.push({ date, reason });
      if (since > from) { skip(`無効化の時刻 ${workflow.updated_at} がこの日の始まりより後`); continue; }
      const runs = await get(`/actions/workflows/${PRIMARY_WORKFLOW}/runs?created=${iso(from)}..${iso(to)}&per_page=1`);
      if (!Number.isInteger(runs?.total_count)) throw Error('run count');
      if (runs.total_count > 0) { skip(`run が ${runs.total_count} 件ある（reconcile-runs の担当）`); continue; }
      const pullsOf = async branch => {
        const pulls = await get(`/pulls?state=all&head=${encodeURIComponent(`simplememofast:${branch}`)}&per_page=1`);
        if (!Array.isArray(pulls)) throw Error('pull inventory');
        return pulls;
      };
      const autopilot = `claude/obsidian-auto-${compact(date)}`;
      if ((await pullsOf(autopilot)).length) { skip(`${autopilot} の PR がある`); continue; }
      const [article] = await pullsOf(`${ARTICLE_ROUTE.branchPrefix}${compact(date)}`);
      if (article !== undefined && !Number.isInteger(article?.number)) throw Error('article pull number');
      rows.push(noRunRow(date, { disabledAt: workflow.updated_at, from: iso(from), to: iso(to), detectedAt: new Date(now).toISOString(), articlePr: article?.number ?? null }));
    }
    return { rows, undetermined };
  } catch (e) {
    console.error(`# 運転の無かった日を確かめられない: ${e.message}（無運転という意味ではない）`);
    return null;
  }
}

function noRunRow(date, { disabledAt, from, to, detectedAt, articlePr }) {
  return {
    run_id: `ap-${compact(date)}-none`, date_jst: date, route: 'none', attempted: false, outcome: 'no_run',
    // 種別は 08-16・08-17 と同じ。failed_at は書かない: 故障の時刻は無い。
    failure_class: 'route-absent',
    failure_reason: `主系のワークフローは ${disabledAt} から手動で無効化されていて、この日の run は0件。ほかの自動運転の経路は退役中で、自動運転の PR も無い。Mac の起動は未確認`,
    detected_at: detectedAt,
    detected_note: `GitHub Actions API: ${PRIMARY_WORKFLOW} state=disabled_manually（${disabledAt}）、created=${from}..${to} の run 0件、当日の自動運転ブランチの PR 0件。`
      + 'Mac Codex と Claude の予約は退役中で、起動の有無はこの照合では未確認（起動しても着手前の判定が skip_observation_retired で止める）。'
      + `Cloudflare の記事の経路（オーナーが1本ごとに承認）は、動いたかどうかも含めてこの行では数えていない（当日の記事の PR は${articlePr === null ? '無い' : ` #${articlePr}`}）`,
    stage_note: '**止めていた日。**主系の判定も実行も行われていないので、選択ミスでも実行ミスでもない。誰が何の理由で無効化したかの記録は無い',
  };
}

/** autopilot-runs.mjs --append の引数。書き込みは検証を通すその経路だけ。 */
export function noRunAppendArgs(row, source) {
  const names = { run_id: 'run-id', date_jst: 'date', route: 'route', attempted: 'attempted', outcome: 'outcome',
    failure_class: 'failure-class', failure_reason: 'failure-reason', detected_at: 'detected-at',
    detected_note: 'detected-note', stage_note: 'stage-note' };
  return ['--append', ...Object.entries(names).flatMap(([key, flag]) => [`--${flag}`, String(row[key])]), '--source', source];
}

export async function noRunSelftest() {
  const { default: assert } = await import('node:assert/strict');
  const { validate } = await import('../autopilot-runs.mjs');
  const now = Date.parse('2026-12-15T00:10:00Z'), today = '2026-12-15';
  const instant = '2026-10-21T07:21:17.544Z';
  const routineDoc = { observed_at: instant, codex_observation: { observed_at: instant, automations: [{ id: 'obsidian', status: 'PAUSED' }] }, routines: [], intentional_stops: [],
    observation_retirement: { retired_at: '2026-10-21', reason: 'r', approved_by: 'owner', last_claude_observed_at: instant,
      last_codex_observed_at: instant, reactivation: 'x' } };
  assert.equal(retirementStatus(routineDoc, { now }).valid, true, 'fixture: the retirement marker is valid');
  const stopDoc = { agents: { actions: { stopped: false } } };
  const last = { run_id: 'ap-20261211-actions', date_jst: '2026-12-11' };
  const world = (o = {}) => async endpoint => {
    if (o.fail && endpoint.includes(o.fail)) throw Error('network');
    if (endpoint.includes('/runs?')) {
      const from = endpoint.match(/created=([^.]+Z)\.\./)[1];
      return { total_count: o.runs?.[from] ?? 0 };
    }
    if (endpoint.startsWith('/pulls?')) return o.pulls?.some(b => endpoint.includes(encodeURIComponent(b))) ? [{ number: 1 }] : [];
    return { path: `.github/workflows/${PRIMARY_WORKFLOW}`, state: 'disabled_manually', updated_at: '2026-12-11T14:39:08.000Z', ...o.workflow };
  };
  const base = { runsDoc: { runs: [last] }, routineDoc, stopDoc, today, now };
  const see = (o, over = {}) => observeNoRunDays({ ...base, ...over, get: world(o) });
  const dates = r => r.rows.map(x => x.date_jst);

  const normal = await see();
  assert.deepEqual(dates(normal), ['2026-12-12', '2026-12-13', '2026-12-14'], 'every finished day without a row, never today');
  const ledgerRow = row => ({ ...row, external_ref: null, source: 'act-reconcile', failure_stage: 'absent' });
  assert.deepEqual(validate({ runs: normal.rows.map(ledgerRow) }), [], 'the rows are valid ledger rows');
  assert.ok(normal.rows.every(r => !('failed_at' in r)), 'no failure time is invented');
  assert.deepEqual(dates(await see({}, { runsDoc: { runs: [last, { run_id: 'x', date_jst: '2026-12-13', outcome: 'shipped' }] } })),
    ['2026-12-12', '2026-12-14'], 'a day with any row is left alone');
  // 反証: 証拠が1つ欠けたら書かない。
  for (const [name, o, over] of [
    ['enabled workflow', { workflow: { state: 'active' } }],
    ['disabled for inactivity is not a manual stop', { workflow: { state: 'disabled_inactivity' } }],
    ['no retirement marker', {}, { routineDoc: { ...routineDoc, observation_retirement: undefined } }],
    ['a Codex automation not paused', {}, { routineDoc: { ...routineDoc, codex_observation: { observed_at: instant, automations: [{ id: 'obsidian', status: 'ACTIVE' }] } } }],
    ['missing routine ledger', {}, { routineDoc: null }],
    ['unreadable stop ledger', {}, { stopDoc: null }],
  ]) {
    const r = await see(o, over);
    assert.deepEqual([dates(r), r.undetermined.length], [[], 3], name);
  }
  for (const fail of ['/actions/workflows/', '/runs?', '/pulls?']) assert.equal(await see({ fail }), null, `unreadable ${fail} is not zero runs`);
  assert.equal(await see({ workflow: { path: 'other.yml' } }), null, 'another workflow is not evidence');
  assert.equal(await see({ workflow: { updated_at: 'never' } }), null, 'an unreadable stop time is not evidence');
  assert.deepEqual(dates(await see({ workflow: { updated_at: '2026-12-11T15:00:01Z' } })), ['2026-12-13', '2026-12-14'],
    'a day the workflow could still start in is not a stopped day');
  assert.deepEqual(dates(await see({ runs: { '2026-12-12T15:00:00Z': 1 } })), ['2026-12-12', '2026-12-14'], 'the JST day with a run is left to reconcile-runs');
  assert.deepEqual(dates(await see({ pulls: ['claude/obsidian-auto-20261214'] })), ['2026-12-12', '2026-12-13'], 'an autopilot PR means a route worked that day');
  // 記事の経路: 入っていても、止まっていても、記帳は変わらない。行は「数えていない」と言い、PR があれば番号を残す。
  for (const cloudflare of [{ stopped: false }, { stopped: true }, undefined]) {
    const r = await see({ pulls: ['claude/article-20261214'] }, { stopDoc: { agents: { actions: { stopped: false }, cloudflare } } });
    assert.deepEqual(dates(r), dates(normal), 'the article route is not an autopilot route');
    assert.match(r.rows[2].detected_note, /数えていない（当日の記事の PR は #1）/, 'the article PR is named, not hidden');
    assert.match(r.rows[1].detected_note, /数えていない（当日の記事の PR は無い）/);
    assert.deepEqual(validate({ runs: r.rows.map(ledgerRow) }), []);
    assert.equal(automaticNoRunShape(ledgerRow(r.rows[2])), true, 'the note stays an automatic row');
  }
  assert.deepEqual(unrecordedDays({ runs: [] }, RECORD_FROM), [], 'days before the approved start are not filled');
  assert.deepEqual(unrecordedDays(null, today), [], 'an unreadable ledger is not an empty one');
  const row = ledgerRow(normal.rows[0]);
  assert.equal(automaticNoRunShape(row), true);
  for (const change of [{ route: 'actions' }, { source: 'act-reconcile-session' }, { run_id: 'ap-20261213-none' }, { external_ref: '1' },
    { failure_class: 'usage_limit' }, { attempted: true }, { outcome: 'skipped_gate' }, { detected_note: 'session' }, { pr: 1 },
    { detected_at: '2026-12-12T14:59:59Z' }, { date_jst: '2026-12-02', run_id: 'ap-20261202-none' }]) {
    assert.equal(automaticNoRunShape({ ...row, ...change }), false, JSON.stringify(change));
  }
}
