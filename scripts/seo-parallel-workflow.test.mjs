import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { extractCommands, auditExtraction } from './preflight.mjs';
import { wiredChecks, gatingChecks } from './check-selftests.mjs';

const workflow = new URL('../.github/workflows/seo-check.yml', import.meta.url);
const text = fs.readFileSync(workflow, 'utf8');
const lanes = ['seo-core', 'seo-translations', 'seo-pages', 'seo-generators', 'seo-company'];
const jobs = Object.fromEntries([...text.matchAll(/^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:\n|$(?![\s\S]))/gm)].map(m => [m[1], m[2]]));
const aggregate = jobs['seo-check'];
const body = aggregate.match(/          script: \|\n((?:            .*\n|\n)+)/)[1].split('\n').map(line => line.slice(12)).join('\n');
const invoke = needs => vm.runInNewContext(body, { process: { env: { SEO_NEEDS: JSON.stringify(needs) } } });
const green = () => Object.fromEntries(lanes.map(lane => [lane, { result: 'success' }]));

test('original required check is an always-run fail-closed aggregate of all lanes', () => {
  assert.match(aggregate, /^    if: always\(\)\n/);
  assert.deepEqual(aggregate.match(/needs: \[(.*?)\]/)[1].split(', '), lanes);
  assert.match(aggregate, /SEO_NEEDS: \$\{\{ toJSON\(needs\) \}\}/);
  assert.doesNotThrow(() => invoke(green()));
  for (const invalid of [null, {}, [], { ...green(), surprise: { result: 'success' } }]) assert.throws(() => invoke(invalid));
});
for (const lane of lanes) test(`${lane}: failure, skipped, cancelled, missing or unknown cannot pass`, () => {
  for (const result of ['failure', 'skipped', 'cancelled', '', undefined, 'neutral']) {
    const needs = green(); needs[lane] = { result }; assert.throws(() => invoke(needs), undefined, `Reject ${lane}: ${result}`);
  }
  const missing = green(); delete missing[lane]; assert.throws(() => invoke(missing));
});

test('each lane checks out the isolated event tree, with history for the gates that read it', () => {
  for (const lane of lanes) {
    assert.ok(jobs[lane], lane);
    assert.doesNotMatch(jobs[lane], /^    (?:if|needs|continue-on-error):/m);
    assert.match(jobs[lane], /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/);
    const depth = ['seo-pages', 'seo-generators'].includes(lane) ? '0' : '1';
    assert.deepEqual(jobs[lane].match(/fetch-depth: .*/g), ['fetch-depth: ' + depth], lane);
    assert.doesNotMatch(jobs[lane], /^          (?:ref|sparse-checkout|filter):/m);
    assert.match(jobs[lane], /persist-credentials: false/);
    assert.match(jobs[lane], /actions\/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1/);
    assert.match(jobs[lane], /node-version-file: \.github\/node-version\n/);
    assert.match(jobs[lane], /package-manager-cache: false/);
  }
  assert.match(text, /permissions:\n  contents: read/);
  assert.doesNotMatch(text, /contents: write|actions: write|secrets\.|pull_request_target:/);
});

test('the core lane adds the commit history before its checks, and tries three times', () => {
  const step = text => text.split(/^      - /m).find(s => s.includes('git fetch '));
  for (const lane of lanes.slice(1)) assert.equal(step(jobs[lane]), undefined, lane);
  const core = jobs['seo-core'], history = step(core);
  assert.match(history, /--filter=blob:none --unshallow origin '\+refs\/heads\/\*:refs\/remotes\/origin\/\*' '\+refs\/tags\/\*:refs\/tags\/\*' && exit 0\n/);
  assert.ok(core.indexOf(history) < core.search(/\brun: (?:node|python3) /));
  const script = history.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  for (const [failures, status] of [[0, 0], [2, 0], [3, 1]]) {
    const fake = `n=0; sleep() { :; }; git() { n=$((n+1)); echo "$n $1"; [ $n -gt ${failures} ]; }\n`;
    const run = spawnSync('bash', ['-e', '-c', fake + script], { encoding: 'utf8' });
    assert.equal(run.status, status, `${failures} failed fetches`);
    assert.equal(run.stdout.trim().split('\n').at(-1), `${Math.min(failures + 1, 3)} fetch`);
  }
});

test('scope production and all conditional consumers stay in the core', () => {
  assert.match(jobs['seo-core'], /id: routine_scope/);
  assert.equal((jobs['seo-core'].match(/steps\.routine_scope\.outputs\./g) || []).length, 5);
  for (const lane of lanes.slice(1)) assert.doesNotMatch(jobs[lane], /routine_scope|\n        if:/);
});

test('public IndexNow side effect remains after every gate, with its exact old policy', () => {
  assert.doesNotMatch(jobs['seo-core'], /node scripts\/indexnow-notify.js --since/);
  assert.ok(aggregate.indexOf('Require every mandatory SEO lane') < aggregate.indexOf('IndexNow notification'));
  assert.match(aggregate, /if: github.ref == 'refs\/heads\/main' && github.event_name == 'push'\n        run: node scripts\/indexnow-notify.js --since 1\n        continue-on-error: true/);
  assert.match(aggregate, /fetch-depth: 0/);
  const steps = aggregate.split(/^      - /m).slice(1);
  assert.equal(steps.length, 4);
  assert.doesNotMatch(steps[0], /^        if:/m, 'always evaluate the mandatory results');
  assert.match(steps[1], /^uses: actions\/checkout@/);
  assert.match(steps[2], /^uses: actions\/setup-node@/);
  for (const step of steps.slice(1)) {
    assert.match(step, /^        if: github\.ref == 'refs\/heads\/main' && github\.event_name == 'push'$/m);
  }
});

test('preflight and selftest-ledger parsers retain every moved command', () => {
  const commands = extractCommands(text).map(c => [c.runner, c.script, ...c.args].join(' '));
  const expected = [
    'python3 scripts/build_site_translations.py --selftest', 'python3 scripts/build_site_translations.py --check',
    'python3 scripts/sync_shared_chrome.py --selftest', 'python3 scripts/sync_shared_chrome.py --check',
    'python3 scripts/generate_sitemap.py --selftest', 'python3 scripts/generate_sitemap.py --check',
    'node scripts/check-generators.mjs --selftest', 'node scripts/check-generators.mjs --check', 'node scripts/check-generators.mjs --run',
    'node --test growth/lib/company.test.mjs growth/lib/company-connection-evidence.test.mjs growth/lib/company-goal-followup.test.mjs',
  ];
  for (const command of expected) assert.ok(commands.includes(command), command);
  assert.deepEqual(auditExtraction(text).dropped.unknown, []);
  for (const file of ['scripts/build_site_translations.py', 'scripts/sync_shared_chrome.py', 'scripts/generate_sitemap.py', 'scripts/check-generators.mjs']) {
    assert.ok(wiredChecks(workflow).includes(file), file);
    assert.ok(gatingChecks(workflow).includes(file), file);
  }
});

test('next job condition cannot incorrectly demote previous mandatory final step', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-wiring-'));
  try {
    const file = path.join(dir, 'workflow.yml');
    fs.writeFileSync(file, 'jobs:\n  mandatory:\n    steps:\n      - run: node scripts/last.mjs --check\n  conditional:\n    if: always()\n    steps:\n      - uses: actions/checkout@pin\n');
    assert.deepEqual(gatingChecks(file), ['scripts/last.mjs']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
