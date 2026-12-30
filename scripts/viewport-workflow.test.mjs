import './viewport-scope.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WORKFLOW, STEP, unchangedLine } from './lib/viewport-health.mjs';

const read = name => fs.readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const gate = read('seo-check.yml'), report = read(WORKFLOW);
const block = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)));

test('full report has identical revision triggers and an independent cancellation group', () => {
  assert.equal(block(report, 'on:\n', '\nconcurrency:'), block(gate, 'on:\n', '\n# Validate').trimEnd() + '\n');
  assert.match(report, /group: viewport-full-report-/);
  assert.match(report, /cancel-in-progress: \$\{\{ github.ref != 'refs\/heads\/main' \}\}/);
  assert.doesNotMatch(report, /pull_request_target:|workflow_run:|workflow_dispatch:|needs:/);
});

test('both workflows check out the event revision with the same pinned tools', () => {
  const setup = text => block(text, '      - uses: actions/checkout@', '      - name:');
  // Comments describe the next step and differ; compare executable setup lines.
  const executable = text => text.split('\n').filter(line => line.trim() && !line.trim().startsWith('#')).join('\n');
  // Render every file from the event tree. The gate adds its history in a later step.
  assert.match(setup(gate), /^          fetch-depth: 1$/m);
  assert.equal(executable(setup(report)), executable(setup(gate)));
  assert.match(report, /persist-credentials: false/);
  assert.doesNotMatch(report, /\n\s+ref:|secrets\.|actions: write|contents: write|actions: read/);
  assert.match(report, /permissions:\n  contents: read/);
});

test('only exhaustive rendering leaves the merge gate; all browser safety tests remain mandatory', () => {
  for (const command of ['node scripts/check-viewport-overflow.mjs --static',
    'node --test scripts/webkit-driver.test.mjs scripts/viewport-health.test.mjs scripts/viewport-pool.test.mjs',
    'node --test scripts/viewport-pool-browser.test.mjs']) assert.ok(gate.includes(command), command);
  assert.doesNotMatch(gate, /node scripts\/check-viewport-overflow.mjs --report/);
  const integration = block(gate, '      - name: Viewport renderer pool browser integration', '      # 【性質テスト】');
  assert.doesNotMatch(integration, /continue-on-error|\|\| true|\n\s+if:/);
  assert.ok(report.includes(`- name: ${STEP}`));
  assert.match(report, /node scripts\/check-viewport-overflow.mjs --report\n/);
  assert.doesNotMatch(report, /--scope|--changed|--width|--pages|--reuse|\n\s+VIEWPORT_[A-Z_]+:/);
  assert.match(report, /webkit2gtk-driver xvfb x11-utils/);
  assert.match(report, /webkitgtk-webdriver xvfb x11-utils/);
});

test('the merge gate prepares the display only if missing and leaves WebKit to the report', () => {
  const setup = block(gate, '      - name: Prepare Xvfb', '      - name: WebKit transport failures');
  assert.match(setup, /timeout-minutes: 10/);
  assert.deepEqual(setup.split('run: |')[1].trim().split('\n').map(line => line.trim()), [
    'if [ ! -x /usr/bin/Xvfb ] || [ ! -x /usr/bin/xdpyinfo ]; then',
    'sudo apt-get update -qq',
    'sudo apt-get install -y --no-install-recommends xvfb x11-utils',
    'fi',
  ]);
  assert.doesNotMatch(gate, /^\s*sudo apt-get install[^\n]*webkit/im);
});

test('daily keeps both suites while auto-merge still listens only to SEO Validation', () => {
  const daily = read('main-daily-validation.yml');
  assert.ok(daily.includes('uses: ./.github/workflows/seo-check.yml'));
  assert.ok(daily.includes(`uses: ./.github/workflows/${WORKFLOW}`));
  assert.doesNotMatch(read('auto-merge.yml'), /Viewport Full Report|viewport-full-report/);
});

// All or nothing: a pull request renders every page at every width in both engines, or it renders nothing and says so.
test('a pull request is rendered completely or not at all; push and daily runs always completely', t => {
  const steps = report.split(/\n(?= {6}- )/).map(text => text.split('\n').filter(line => !/^\s*#/.test(line)).join('\n'));
  const named = name => {
    const found = steps.filter(text => text.startsWith(`      - name: ${name}`));
    assert.equal(found.length, 1, name);
    return found[0];
  };
  const scope = named('Does the pull request change anything that is rendered?');
  assert.match(scope, /^ {8}id: scope$/m);
  assert.match(scope, /^ {8}if: github\.event_name == 'pull_request'$/m);
  assert.match(scope, /^ {8}continue-on-error: true$/m, 'a failed decision renders');
  assert.match(scope, /^ {10}PR_HEAD: \$\{\{ github\.event\.pull_request\.head\.sha \}\}$/m);
  assert.match(scope, /^ {8}run: node scripts\/viewport-scope\.mjs$/m);
  assert.match(named('Install WebKit'), /^ {8}if: steps\.scope\.outputs\.unchanged == ''$/m);
  const measure = named(STEP);
  assert.doesNotMatch(measure, /^ {8}if:/m, 'it runs and prints one line in either case');
  assert.match(measure, /^ {10}UNCHANGED: \$\{\{ steps\.scope\.outputs\.unchanged \}\}$/m);
  assert.equal(report.match(/steps\.scope/g).length, 2, 'the decision is used in these two places only');

  // The step's own shell lines, with stand-ins for the two commands they start.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'viewport-workflow-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  for (const name of ['npm', 'node']) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*"\n`, { mode: 0o755 });
  const shell = measure.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const run = UNCHANGED => spawnSync('/bin/bash', ['-e', '-c', shell], { encoding: 'utf8', env: { PATH: bin, UNCHANGED } });
  const line = unchangedLine('a'.repeat(40));
  assert.deepEqual([run(line).status, run(line).stdout], [0, `${line}\n`]);
  assert.deepEqual([run('').status, run('').stdout.split('\n')], [0, ['npm i --no-save --ignore-scripts playwright-core@1.66.1',
    'node scripts/check-viewport-overflow.mjs --selftest', 'node scripts/check-viewport-overflow.mjs --report', '']]);
});
