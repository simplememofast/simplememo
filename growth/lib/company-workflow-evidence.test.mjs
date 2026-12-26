import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { workflowEvidence, workflowMaterial, workflowReport } from './company-workflow-evidence.mjs';

const site = '.github/workflows/sample.yml', api = '../simplememo-api/' + site;
const observed_at = '2026-12-24T00:00:00.123456+00:00';
const now = new Date('2026-12-25T15:00:00Z');
const iso = n => '2026-12-' + n;
const absence = n => ({ date_jst: iso(n), run_id: 'r' + n, outcome: 'no_run', attempted: false,
  failure_stage: 'absent', route: 'none', source: 'test' });
const task = (i, evidence, credited = 1) => ({ source_index: i, evidence, current_score_contribution: { numerator: credited } });
const flow = (id, repo, state = 'active', name = site) => ({ id, repo, state, path: name, sha: 'a'.repeat(40),
  definition_present: true, observed_runs: [], code_paths: [site, 'scripts/shared.mjs'] });
const run = (id, day, conclusion) => ({ id, run_attempt: 1, head_sha: 'b'.repeat(40), status: 'completed', conclusion,
  created_at: iso(day) + 'T11:00:00Z', updated_at: iso(day) + 'T11:01:00Z',
  html_url: 'https://github.com/simplememofast/simplememo/actions/runs/' + id });

function setup(t) {
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'company-workflow-'));
  t.after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(stateRoot, 'discovery'));
  const file = path.join(stateRoot, 'discovery/github.json');
  const doc = { observed_at, workflows: [flow(11, 'simplememo'), flow(12, 'simplememo-api', 'disabled_manually')] };
  doc.workflows[0].observed_runs.push(run(70, 20, 'success'), run(72, 23, 'failure'), run(71, 21, 'success'));
  const registry = { schema_version: 1, generated_at: '2026-12-25T12:00:00Z', discovery_surfaces: [] };
  const seal = () => {
    const bytes = JSON.stringify(doc);
    fs.writeFileSync(file, bytes);
    registry.discovery_surfaces = [{ id: 'github.json', state: 'observed',
      observed_at: doc.observed_at, sha256: createHash('sha256').update(bytes).digest('hex') }];
  };
  seal();
  const ledger = [task(1, [site, api, site]), task(2, [api]), task(3, ['scripts/shared.mjs']), task(4, [site], 0)];
  const read = (options = {}) => workflowEvidence({ stateRoot, registry, ledger, runs: { runs: [absence(25)] }, now, ...options });
  return { doc, registry, file, read, seal };
}

test('direct paths preserve repo, task identity and overlapping outcomes, independent of job order', t => {
  const f = setup(t), q = f.read();
  assert.equal(q.observed_at, observed_at);
  assert.equal(q.credited, 3);
  assert.equal(q.directly_linked, 2);
  assert.equal(q.references.length, 2);
  assert.deepEqual(q.references.find(r => r.file === site).task_indices, [1]);
  assert.deepEqual(q.by_state, { disabled: 2, failure: 1, success: 0, no_observed_run: 0, unverified: 0, other: 0 });
  assert.match(workflowReport(q).join('\n'), /2 of 3 credited tasks/);
  const v = workflowMaterial(q);
  f.doc.workflows.reverse();
  f.doc.observed_at = '2026-12-24T01:00:00Z';
  f.seal();
  assert.deepEqual(workflowMaterial(f.read()), v);
  f.doc.workflows[0].state = 'active';
  f.seal();
  assert.equal(f.read().by_state.no_observed_run, 2);
  assert.notDeepEqual(workflowMaterial(f.read()), v);
});

test('unverifiable, future, duplicate or forged sources do not appear healthy or hide run history', t => {
  const f = setup(t);
  const unavailable = () => {
    const r = f.read();
    assert.equal(r.state, 'unverified');
    assert.equal(r.autopilot.state, 'no_run');
    assert(!Object.hasOwn(r, 'by_state'));
  };
  fs.appendFileSync(f.file, ' ');
  unavailable();
  f.seal(); f.registry.discovery_surfaces.push(f.registry.discovery_surfaces[0]);
  unavailable();
  for (const time of ['2026-02-30T00:00:00Z', '2026-12-26T01:00:00Z', null]) {
    f.doc.observed_at = time; f.seal(); unavailable();
  }
  f.doc.observed_at = observed_at; f.seal();
  fs.renameSync(f.file, f.file + '.other'); unavailable();
  fs.symlinkSync(f.file + '.other', f.file); unavailable();
  assert.equal(f.read({ registry: null }).state, 'unverified');
  assert.deepEqual(workflowReport(null), []);
  assert.equal(workflowMaterial(null), null);
});

test('one ambiguous workflow leaves an independent disabled reference intact', t => {
  const f = setup(t), orig = structuredClone(f.doc.workflows);
  for (const change of [
    a => a.push(structuredClone(a[0])),
    a => a.push(flow(11, 'simplememo', 'active', '.github/workflows/other.yml')),
    a => { a[0].definition_present = false; },
    a => { a[0].observed_runs[1].html_url = 'https://example.org'; },
    a => { a[0].observed_runs[1].updated_at = '2026-12-25T01:00:00Z'; },
    a => { a[0].observed_runs.push(run(74, 23, 'success')); },
    a => { a[0].observed_runs.push(null); },
    a => { a[0].observed_runs[1].run_attempt = 0; },
  ]) {
    f.doc.workflows = structuredClone(orig); change(f.doc.workflows); f.seal();
    const q = f.read();
    assert.equal(q.by_state.unverified, 1);
    assert.equal(q.by_state.disabled, 2);
    assert.equal(q.by_state.success + q.by_state.failure, 0);
  }
  f.doc.workflows = orig;
  f.doc.workflows[0].observed_runs[1].conclusion = 'cancelled'; f.seal();
  assert.equal(f.read().by_state.other, 1);
  f.doc.workflows[0].observed_runs[1].conclusion = 'success'; f.seal();
  assert.equal(f.read().by_state.success, 1);
});

test('completed JST dates count once, skipped gates do not cancel an absence, gaps end the window', t => {
  const f = setup(t);
  const gate = { ...absence(24), run_id: 'gate', route: 'actions', outcome: 'skipped_gate',
    failure_stage: 'eligibility', eligibility_verdict: 'declined_unrecorded', gate_code: null };
  const entries = [absence(22), absence(24), gate, absence(25), absence(26)];
  const on = (date, runs = entries) => f.read({ now: date, runs: { runs } });
  const q = on(now);
  assert.deepEqual(q.autopilot, { state: 'no_run', through: iso(25), from: iso(24), days: 2, preceding_day_recorded: false });
  const dayLater = new Date(+now + 86400000);
  assert.equal(on(dayLater).autopilot.days, 3);
  assert.deepEqual(workflowMaterial(q), workflowMaterial(on(dayLater)));
  assert.equal(on(new Date(+now - 1), entries.slice(0, -1)).autopilot.through, iso(24));
  assert.equal(on(now, [absence(26)]).autopilot.state, 'missing_day');
  assert.equal(on(now, [{ ...gate, date_jst: iso(25) }]).autopilot.state, 'no_absence_entry');
  assert.notDeepEqual(workflowMaterial(q), workflowMaterial(on(now, [])));
  for (const invalid of [null, [absence(27)], [absence(25), absence(25)], [{ ...absence(25), date_jst: '2026-02-30' }]]) {
    const r = on(now, invalid);
    assert.equal(r.autopilot.state, 'unverified');
    assert.equal(r.by_state.disabled, 2);
  }
});
