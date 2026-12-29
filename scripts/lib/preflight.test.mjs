// `node scripts/preflight.mjs` の、同時に回す・時間を出す・関係する物だけ選ぶ、の試験。
// 直列の実行と一時コピーの試験は scripts/refactor.test.mjs、導出の試験は preflight.mjs --selftest にある。
//   単独で回す: node --test scripts/lib/preflight.test.mjs（CI では refactor.test.mjs が import する）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runChecks, runChecksParallel, withDirectGit } from './preflight-runner.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const check = (script, ...args) => ({ runner: 'node', script, args });

/** preflight だけを持つ、使い捨ての小さなリポジトリ。scripts は「名前 → 中身」。 */
function fixture(t, scripts, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  for (const rel of ['scripts/preflight.mjs', 'scripts/lib/preflight-runner.mjs']) {
    write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  }
  for (const [name, text] of Object.entries(scripts)) write(`scripts/${name}`, text);
  write('.github/workflows/seo-check.yml', Object.keys(scripts).map((name) => `run: node scripts/${name}\n`).join(''));
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  const run = (...args) => spawnSync(process.execPath, ['scripts/preflight.mjs', ...args], { cwd: dir, encoding: 'utf8' });
  return { dir, write, run };
}

test('git itself goes in front of the launcher, and only a folder that has it', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-git-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  assert.equal(withDirectGit('/usr/bin', () => `${folder}\n`), '/usr/bin');
  fs.writeFileSync(path.join(folder, 'git'), '');
  assert.equal(withDirectGit('/usr/bin', () => `${folder}\n`), `${folder}${path.delimiter}/usr/bin`);
  for (const answer of [undefined, '']) assert.equal(withDirectGit('/usr/bin', () => answer), '/usr/bin');
  const version = (PATH) => spawnSync('git', ['--version'], { env: { ...process.env, PATH }, encoding: 'utf8' }).stdout;
  assert.match(version(process.env.PATH), /^git version /);
  assert.equal(version(withDirectGit(process.env.PATH)), version(process.env.PATH));
});

test('a check on macOS does not start the launcher', (t) => {
  const { run } = fixture(t, { 'which.mjs': `import { execFileSync } from 'node:child_process';
    const found = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    process.exit(process.platform === 'darwin' && found === '/usr/bin/git' ? 1 : 0);` });
  assert.equal(run().status, 0);
});

test('parallel runner prints and reports exactly like the serial one', async () => {
  const commands = ['slow', 'fast', 'broken', 'last'].map((name) => check(`scripts/${name}.mjs`, '--check'));
  const answer = (args) => (args[0].includes('broken') ? { status: 1, stdout: 'reason' } : { status: 0 });
  const collect = async (runner, execute, extra) => {
    const lines = [];
    const failed = await runner(commands, { root: '/fixture', log: (line) => lines.push(line), execute, ...extra });
    return { lines, failed: failed.map(({ label, out }) => ({ label, out })) };
  };
  const wait = { slow: 40, fast: 1, broken: 5, last: 1 };
  const serial = await collect(runChecks, (_node, args) => answer(args));
  const parallel = await collect(runChecksParallel, async (_node, args) => {
    await new Promise((done) => setTimeout(done, wait[path.basename(args[0], '.mjs')]));
    return answer(args);
  }, { jobs: 3 });
  assert.deepEqual(parallel, serial);
  assert.deepEqual(serial.failed, [{ label: 'broken.mjs --check', out: 'reason' }]);
});

test('parallel runner respects the limit, isolates the generators and removes their copy', async () => {
  const live = new Set();
  const seen = [];
  const times = [];
  let removed = 0;
  const generators = check('scripts/check-generators.mjs', '--run');
  const commands = [check('a'), check('b'), check('c'), generators, check('d'), check('e')];
  await runChecksParallel(commands, {
    root: '/repo', jobs: 2, log() {}, onDone: (time) => times.push(time),
    createMirror: () => ({ directory: '/copy', cleanup() { removed += 1; } }),
    async execute(_node, [script], { cwd }) {
      live.add(script);
      seen.push({ script, cwd, beside: live.size - 1 });
      await new Promise((done) => setTimeout(done, 5));
      live.delete(script);
      return { status: 0 };
    },
  });
  assert.equal(Math.max(...seen.map(({ beside }) => beside)), 1, 'two at a time');
  assert.deepEqual(seen.find(({ script }) => script === generators.script), { script: generators.script, cwd: '/copy', beside: 0 });
  assert.ok(seen.filter(({ script }) => script !== generators.script).every(({ cwd }) => cwd === '/repo'));
  assert.equal(removed, 1);
  assert.equal(times.length, commands.length);
  assert.ok(times.every(({ label, ms }) => label && ms > 0));
});

test('--jobs gives the same output as the serial run, and --timings adds the time of each check', (t) => {
  const { run } = fixture(t, {
    'a.mjs': 'setTimeout(() => {}, 100);', 'b.mjs': '', 'c.mjs': 'console.log("why it broke"); process.exit(1);',
  });
  const serial = run();
  assert.equal(serial.status, 1);
  assert.match(serial.stdout, /3 本中 1 本失敗[^]*why it broke/);
  const again = '\n同時に回して落ちた 1 本を、1本ずつ回し直す（こちらの結果を採る）\n  FAIL  c.mjs\n';
  const parallel = run('--jobs', '3');
  assert.equal(parallel.status, 1);
  assert.equal(parallel.stdout.replace(again, ''), serial.stdout);
  const timed = run('--timings', '--only', 'b.mjs');
  assert.equal(timed.status, 0);
  assert.match(timed.stdout, /1 本中 0 本失敗\n\n所要時間（長い順）:\n +\d+\.\d 秒 {2}b\.mjs\n1本ごとの合計/);
  for (const bad of ['0', '-1', '1.5', 'x']) assert.equal(run('--jobs', bad).status, 2, bad);
});

test('a check that fails among others but passes alone is not reported as broken', (t) => {
  const failsOnce = 'import fs from "node:fs"; if (!fs.existsSync("ran")) { fs.writeFileSync("ran", ""); process.exit(1); }';
  const { dir, run } = fixture(t, { 'fails-once.mjs': failsOnce, 'other.mjs': '' });
  const result = run('--jobs', '2');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout,
    /FAIL {2}fails-once\.mjs\n[^]*同時に回して落ちた 1 本を[^\n]*\n {2}ok {4}fails-once\.mjs\n\n2 本中 0 本失敗/);
  fs.rmSync(path.join(dir, 'ran'));
  assert.equal(run().status, 1, 'the serial run, like CI, never tries again');
});
