import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const growth = fileURLToPath(new URL('..', import.meta.url));
const design = {
  control: { kind: 'pre_post', note: 'Compare complete 28-day windows.', confounders: 'Seasonality' },
  min_sample: { metric: 'impressions', threshold: 100, rationale: 'Half of baseline exposure.' },
  stop_conditions: ['Stop on broken tracking.'],
};

function fixture(t) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'sm-experiment-'));
  const root = path.join(tmp, 'growth');
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  for (const file of ['scripts/experiments.mjs', 'lib/ledger.mjs', 'lib/experiment-coexistence.mjs',
    'lib/gsc.mjs', 'lib/experiment-evidence.mjs']) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    cpSync(path.join(growth, file), target);
  }
  const ledger = path.join(root, 'experiments/experiments.json');
  mkdirSync(path.dirname(ledger));
  writeFileSync(ledger, JSON.stringify({ version: 1, experiments: [] }));
  function register(plan, includeDesign = true) {
    writeFileSync(path.join(root, 'plan.json'), JSON.stringify(plan));
    return spawnSync(process.execPath, ['scripts/experiments.mjs', 'add', '--page', '/example/', '--type',
      'content_rewrite', '--started', '2026-12-26', '--evaluate', '2027-01-26', '--baseline-clicks', '0',
      '--baseline-impressions', '200', '--baseline-ctr', '0', '--baseline-position', '7.5',
      '--baseline-window', '2026-11-23..2026-12-20', ...(includeDesign ? ['--design', 'plan.json'] : [])],
      { cwd: root, encoding: 'utf8' });
  }
  return { register, entries: () => JSON.parse(readFileSync(ledger, 'utf8')).experiments };
}

test('add records the comparison design and preserves zero baselines', t => {
  const { register, entries } = fixture(t);
  const result = register(design);
  assert.equal(result.status, 0, result.stderr);
  const [entry] = entries();
  for (const key of Object.keys(design)) assert.deepEqual(entry[key], design[key]);
  assert.equal(entry.baseline.ctr, 0);
  assert.equal(entry.baseline.clicks, 0);
  assert.equal(entry.status, 'running');
});

test('add rejects missing controls and attempts to override canonical fields before writing', t => {
  const { register, entries } = fixture(t);
  for (const invalid of [null, [], { ...design, stop_conditions: [] },
    { ...design, control: { kind: 'pre_post', note: 'Same page' } },
    { ...design, status: 'evaluated' }, { ...design, baseline: { clicks: 1 } }]) {
    assert.equal(register(invalid).status, 2);
    assert.deepEqual(entries(), []);
  }
});

test('add requires an explicit design even if a plan file already exists', t => {
  const { register, entries } = fixture(t);
  const result = register(design, false);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--design/);
  assert.deepEqual(entries(), []);
});
