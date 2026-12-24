// 「止まったことを知らせる」仕組みの契約: 外の見張りへの合図（heartbeat.yml）と、Cron Health 自身の見張り。
// 通信はしない（curl と GitHub は偽物）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LABEL, silentReason, watchCronHealth } from './lib/cron-health-alive.mjs';
import { SCHEDULE_EXPECTATIONS } from './lib/cron-silence.mjs';
import { HEALTH_LABELS } from './health-intake.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflow = (name) => fs.readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8');
const KEY = 'test-ping-key-0123456789';

// ---- 合図 ----

/** heartbeat.yml の run: をそのまま bash で動かす。curl は、標準入力と引数を書き残す偽物。 */
function ping(t, env, { status = '200', exit = 0 } = {}) {
  const source = workflow('heartbeat.yml').split('        run: |\n')[1].split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heartbeat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'curl'), `#!/bin/bash\ncat > "$LOG/stdin"\nprintf '%s\\n' "$@" > "$LOG/args"\nprintf '%s' '${status}'\nexit ${exit}\n`, { mode: 0o755 });
  const run = spawnSync('bash', ['-e', '-c', source], { encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin`, LOG: dir, ...env } });
  const read = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
  return { code: run.status, out: run.stdout + run.stderr, stdin: read('stdin'), args: read('args') };
}

test('鍵が無ければ何も送らず、成功で終わる', (t) => {
  for (const HC_PING_KEY of [undefined, '']) {
    const r = ping(t, { ...(HC_PING_KEY === undefined ? {} : { HC_PING_KEY }), SLUG: 'index-status', OK: 'true' });
    assert.deepEqual([r.code, r.stdin], [0, null]);
  }
});

test('送るのは名前と成否だけ。鍵は引数にもログにも出さない', (t) => {
  const good = ping(t, { HC_PING_KEY: KEY, SLUG: 'index-status', OK: 'true' });
  assert.deepEqual([good.code, good.stdin], [0, `url = "https://hc-ping.com/${KEY}/index-status?create=1"\n`]);
  assert.equal(ping(t, { HC_PING_KEY: KEY, SLUG: 'index-status', OK: 'false' }).stdin, `url = "https://hc-ping.com/${KEY}/index-status/fail?create=1"\n`);
  // 成否が読めないときは失敗の側に倒す
  assert.match(ping(t, { HC_PING_KEY: KEY, SLUG: 'index-status', OK: '' }).stdin, /\/fail\?/);
  assert.doesNotMatch(good.args + good.out, new RegExp(KEY));
  assert.doesNotMatch(good.args, /--data|--form|--upload|-d\b|-T\b/);
  // 相手が長い Retry-After を返しても、ジョブの上限（5分）で取り消されない。取り消しは run の失敗に見える。
  assert.match(good.args, /--retry-max-time\n60\n/);
});

test('送れなくても本体を赤くせず、形の違う鍵と名前では送らない', (t) => {
  for (const [status, exit] of [['404', 0], ['000', 7], ['500', 22]]) {
    const r = ping(t, { HC_PING_KEY: KEY, SLUG: 'index-status', OK: 'true' }, { status, exit });
    assert.equal(r.code, 0); assert.match(r.out, /::warning/);
  }
  for (const env of [{ HC_PING_KEY: `${KEY}"\nurl = "https://evil.example` }, { SLUG: 'a/../b' }, { SLUG: '' }, { HC_PING_KEY: 'short' }]) {
    const r = ping(t, { HC_PING_KEY: KEY, SLUG: 'index-status', OK: 'true', ...env });
    assert.deepEqual([r.code, r.stdin], [0, null]);
  }
});

const CALLERS = { 'index-status.yml': 'index-status', 'seo-daily.yml': 'seo-daily', 'cron-health.yml': 'cron-health',
  'date-lookahead.yml': 'deadlines', 'main-daily-validation.yml': 'site-checks', 'autopilot-act.yml': 'autopilot-act' };
test('呼び出し側は、定期実行のときだけ・ほかのジョブの後に・その1つの鍵だけを渡す', () => {
  const guide = fs.readFileSync(path.join(ROOT, 'docs/ops/alerts.md'), 'utf8');
  for (const [file, slug] of Object.entries(CALLERS)) {
    const [jobs, job] = workflow(file).split('\n  heartbeat:\n');
    assert.ok(job, file);
    const names = [...jobs.split('\njobs:\n')[1].matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1]).filter((n) => n !== 'observation');
    assert.equal(/needs: \[(.+)\]/.exec(job)[1], names.join(', '), `${file}: 全部のジョブの後に送る`);
    assert.match(job, /\n? {4}if: always\(\) && github\.event_name == 'schedule'\n/, file);
    assert.match(job, new RegExp(`\\n {6}slug: ${slug}\\n {6}ok: \\$\\{\\{ .+ \\}\\}\\n {4}secrets:\\n {6}HC_PING_KEY: \\$\\{\\{ secrets\\.HC_PING_KEY \\}\\}\\n$`), file);
    assert.ok(guide.includes(`\`${slug}\``), `docs/ops/alerts.md に ${slug} がある`);
  }
  assert.match(workflow('heartbeat.yml'), /\npermissions: \{\}\n/);
  const users = fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => workflow(f).includes('HC_PING_KEY'));
  assert.deepEqual(users.sort(), [...Object.keys(CALLERS), 'heartbeat.yml'].sort());
});

test('Apple とドメインの更新は、別の名前で、ほかの期限と関係なく知らせる', () => {
  const job = workflow('date-lookahead.yml').split('\n  renewals:\n')[1].split('\n  heartbeat:\n')[0];
  assert.match(job, /\n {4}if: always\(\) && github\.event_name == 'schedule'\n/);
  assert.match(job, /\n {6}slug: renew-apple-domain\n {6}ok: \$\{\{ needs\.lookahead\.outputs\.renewals == 'false' \}\}\n/);
  assert.match(workflow('date-lookahead.yml'), /\n {6}renewals: \$\{\{ steps\.renewals\.outputs\.renewals \}\}\n/);
  assert.ok(fs.readFileSync(path.join(ROOT, 'docs/ops/alerts.md'), 'utf8').includes('`renew-apple-domain`'));
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/date-lookahead.mjs'), '--renewals'], { encoding: 'utf8' });
  assert.match(run.stdout, /^renewals=(true|false)\n$/);
});

test('成功と数えるのは、成功したときと、わざと止めた分（skipped）だけ', () => {
  // GitHub の式は、この範囲では JavaScript と同じ意味になる。
  const ok = (file, results, outputs = {}) => {
    const expression = /\n {6}ok: \$\{\{ (.+) \}\}\n/.exec(workflow(file).split('\n  heartbeat:\n')[1])[1].replace(/needs\.([a-z-]+)\./g, "needs['$1'].");
    const needs = Object.fromEntries(Object.entries(results).map(([job, result]) => [job, { result, outputs }]));
    return Function('needs', `return ${expression}`)(needs);
  };
  const seo = (bing, measure = 'success') => ok('seo-daily.yml', { bing, measure });
  assert.deepEqual(['success', 'skipped', 'failure', 'cancelled'].map((r) => seo(r)), [true, true, false, false]);
  for (const bad of ['failure', 'cancelled', 'skipped']) {
    assert.equal(seo('success', bad), false);
    assert.equal(ok('autopilot-act.yml', { act: bad }), false);
    assert.equal(ok('date-lookahead.yml', { lookahead: bad }, { soon: 'false' }), false);
  }
  assert.equal(ok('autopilot-act.yml', { act: 'success' }), true);
  assert.deepEqual(['false', 'true', ''].map((soon) => ok('date-lookahead.yml', { lookahead: 'success' }, { soon })), [true, false, false]);
});

test('期限を過ぎて検査が落ちている日は、期限の Issue を閉じず、成功とも合図しない', async (t) => {
  const script = workflow('date-lookahead.yml').split("name: Open, update or close the lookahead issue")[1].split('          script: |\n')[1].split('\n  # 動いたこと')[0]
    .split('\n').map((l) => l.replace(/^ {12}/, '')).join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookahead-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const AsyncFunction = (async () => {}).constructor, saved = process.env.GITHUB_WORKSPACE;
  t.after(() => { if (saved === undefined) delete process.env.GITHUB_WORKSPACE; else process.env.GITHUB_WORKSPACE = saved; });
  process.env.GITHUB_WORKSPACE = ROOT;
  // import() は Function の中で使えないので、読み込んだ部品を渡す。
  const parts = await import(`${ROOT}/scripts/date-lookahead.mjs`);
  const run = new AsyncFunction('github', 'context', 'core', 'require', 'load', script.replace(/await import\(`[^`]+`\)/, 'load'));
  async function day(already_red) {
    const report = parts.buildReport({ nowMs: Date.now(), horizonDays: 7, total: 1, shiftedFailed: already_red,
      classified: { already_red, artifacts: [], cliffs: [] }, cliffs: [] });
    fs.writeFileSync(path.join(dir, 'r.json'), JSON.stringify(report));
    fs.writeFileSync(path.join(dir, 'r.md'), parts.renderMarkdown(report));
    process.env.REPORT_JSON = path.join(dir, 'r.json'); process.env.REPORT_MD = path.join(dir, 'r.md');
    const f = fakeGitHub([], [{ number: 6, body: '' }]), out = {};
    f.core = { ...f.core, setOutput: (k, v) => { out[k] = v; }, setFailed: (m) => { throw new Error(m); } };
    await run(f.github, f.context, f.core, () => fs, parts);
    const top = f.log.map(([, a]) => a.body).filter(Boolean).at(-1)?.split('\n')[0] ?? null;
    return [out.soon, f.log.some(([, a]) => a.state === 'closed'), /check-mentions/.test(top)];
  }
  const browser = '--test scripts/viewport-pool-browser.test.mjs';
  assert.deepEqual(await day([browser]), ['false', true, false]);
  assert.deepEqual(await day([browser, 'check-mentions.mjs --check']), ['true', false, true], '閉じずに、落ちている検査の名前を先頭に出す');
});

test('日次検査は、前日の行を書く Autopilot Act（09:00 JST）の後に回す', () => {
  const at = (file) => { const [, m, h] = /- cron: '(\d+) (\d+) \* \* \*'/.exec(workflow(file)); return (Number(h) * 60 + Number(m) + 540) % 1440; };
  assert.equal(at('autopilot-act.yml'), 9 * 60);
  assert.ok(at('main-daily-validation.yml') >= at('autopilot-act.yml') + 60);
});

// ---- Cron Health 自身の見張り ----

const NOW = Date.parse('2026-12-24T03:05:00Z');
const active = { path: '.github/workflows/cron-health.yml', state: 'active' };
const start = (created_at, over = {}) => ({ created_at, status: 'completed', conclusion: 'success', ...over });
test('止まった・無効・失敗を理由にし、読めないときは例外にする', () => {
  const reason = (runs, workflowOver = {}, total = runs?.length) => silentReason({ workflow: { ...active, ...workflowOver }, runs, total, now: NOW });
  assert.equal(reason([start('2026-12-23T22:08:00Z')]), null);
  assert.equal(reason([start('2026-12-23T22:08:00Z', { status: 'in_progress', conclusion: null })]), null);
  assert.match(reason([start('2026-12-22T22:08:00Z')]), /直近28時間に定期起動が無い/);
  assert.match(reason([]), /記録が無い/);
  assert.match(reason([start('2026-12-23T22:08:00Z')], { state: 'disabled_manually' }), /無効/);
  assert.match(reason([start('2026-12-23T22:08:00Z', { conclusion: 'failure' })]), /failure/);
  // 記録はあると言いながら中身が空の応答を、「記録が無い」と読まない。
  for (const bad of [() => reason(null), () => reason([start('x')]), () => reason([start('2027-01-01T00:00:00Z')]), () => reason([], { path: 'other.yml' }),
    () => reason([], {}, 134), () => reason([], {}, null)]) assert.throws(bad);
});

function fakeGitHub(runs, issues = []) {
  const log = [], call = (name) => async (args) => { log.push([name, args]); return { data: { number: 9 } }; };
  return { log, now: NOW, core: { notice() {}, warning() {} }, context: { repo: { owner: 'o', repo: 'r' }, serverUrl: 'https://github.com', runId: 1 },
    github: { rest: { actions: { getWorkflow: async () => ({ data: active }), listWorkflowRuns: async (p) => { assert.equal(p.event, 'schedule'); return { data: { total_count: runs?.length ?? 0, workflow_runs: runs } }; } },
      issues: { listForRepo: async () => ({ data: issues }), getLabel: async () => { throw new Error('404'); }, createLabel: call('label'), create: call('create'), update: call('update'), createComment: call('comment') } } } };
}
test('Issue は1件だけ立て、続く間は本文を書き換え、直ったら閉じる', async () => {
  const bot = { login: 'github-actions[bot]' }, silent = [start('2026-12-22T22:08:00Z')], fine = [start('2026-12-23T22:08:00Z')];
  const open = [{ number: 5, pull_request: {}, user: bot }, { number: 7, user: { login: 'someone' } }, { number: 6, user: bot }];
  const names = async (runs, issues) => { const f = fakeGitHub(runs, issues); await watchCronHealth(f); return f.log.map(([n, a]) => [n, a.issue_number ?? null, a.state ?? null]); };
  assert.deepEqual(await names(silent), [['label', null, null], ['create', null, null]]);
  assert.deepEqual(await names(silent, open), [['update', 6, null]]);
  assert.deepEqual(await names(fine, open), [['comment', 6, null], ['update', 6, 'closed']]);
  assert.deepEqual(await names(fine), []);
  for (const status of ['queued', 'in_progress']) assert.deepEqual(await names([start('2026-12-23T22:08:00Z', { status, conclusion: null })], open), [], '始まっただけでは閉じない');
  assert.deepEqual(await names(fine, [open[1]]), [], '人が同じラベルを付けた Issue には触らない');
  assert.deepEqual(await names(silent, [open[1]]), [['label', null, null], ['create', null, null]]);
  const unreadable = fakeGitHub(null, open);
  await assert.rejects(watchCronHealth(unreadable));
  assert.deepEqual(unreadable.log, []);
});

test('2つの見張りは互いの起動を見て、台帳へ運ばれる', () => {
  // 無効にされても例外にしない。例外だと Cron Health が書く前に落ち、2つの見張りが一緒に黙る。
  for (const file of ['autopilot-health.yml', 'autopilot-act.yml']) assert.ok(SCHEDULE_EXPECTATIONS.some((e) => e.path === `.github/workflows/${file}` && e.disabled_is_silence));
  assert.match(workflow('autopilot-health.yml'), /watchCronHealth\(\{ github, context, core \}\)/);
  assert.ok(HEALTH_LABELS[LABEL]);
  assert.notEqual(LABEL, 'ops/cron-failure');
});
