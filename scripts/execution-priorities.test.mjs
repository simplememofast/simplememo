import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { prioritize } from './execution-priorities.mjs';
import { analyse, planTo, executionPlan, fullExecutionPlan, UNLOCKS, BLOCKERS, stillBlocked } from './autonomy-gap.mjs';
import { capture, OWNER_TARGET_AI_EXECUTION_RATE } from './press-release-next.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const now = new Date('2026-09-09T07:00:00Z');
const task = (name, executor, blocker = 'not_started') => ({ area: 'A', task: name, executor, blocker });
const coverage = { tasks: [task('done', 'ai_autonomous'), task('transfer', 'ai_proposes'),
  task('start', 'nobody'), task('physical', 'human_only', 'physical_human'), task('excluded', 'intentional_no')] };
const assessment = (name, over = {}) => ({ area: 'A', task: name, state: 'act', estimated_minutes: 30,
  observed_at: '2026-09-09T06:00:00Z', expires_at: '2026-09-10T06:00:00Z',
  evidence: ['scripts/execution-priorities.mjs'], next_step: 'Execute and verify', ...over });

test('existing transfers gain more than starting a task; neither changes the inventory', () => {
  const before = JSON.stringify(coverage);
  const r = prioritize(coverage, { entries: [assessment('transfer'), assessment('start')] }, now);
  assert.equal(r.opportunities[0].task, 'transfer');
  assert.equal(r.opportunities[0].potential.denominator, 3);
  assert.equal(r.opportunities[1].potential.denominator, 4);
  assert.equal(r.current.ai_executes, 1);
  assert.equal(r.target_ai_execution_rate, 0.98);
  assert.equal(r.target_comparison, 'strictly_greater');
  assert.equal(r.current.defined, 4);
  assert.equal(JSON.stringify(coverage), before);
  assert.deepEqual(new Set(r.opportunities.map(t => t.task)), new Set(['transfer', 'start', 'physical']));
});

test('waiting work and physical boundaries cannot become a quick win', () => {
  const r = prioritize(coverage, { entries: [assessment('transfer', { state: 'wait', estimated_minutes: 1 }),
    assessment('physical', { estimated_minutes: 1 })] }, now);
  assert.equal(r.opportunities[0].task, 'start');
  assert.equal(r.opportunities.find(t => t.task === 'physical').state, 'boundary');
});

test('delegation cannot add a circular dispatch prerequisite to the achievable ceiling', () => {
  const doc = { tasks: [task('done', 'ai_autonomous'),
    task('dispatch', 'human_only', 'circular_prerequisite'),
    task('consent', 'ai_proposes', 'human_consent')] };
  const before = JSON.stringify(doc);
  const r = prioritize(doc, { entries: [assessment('dispatch', { state: 'act' })] }, now);
  assert.equal(r.opportunities.find(t => t.task === 'dispatch').state, 'boundary');
  assert.equal(analyse(doc).ceiling, 1);
  assert.equal(analyse(doc).ceiling_with_handover, 1);
  assert.equal(planTo(doc, 0.999).steps.length, 0);
  assert.equal(executionPlan(doc).classified_ceiling.numerator, 1);
  assert.equal(JSON.stringify(doc), before);
});

test('expired assessments lose their execution recommendation and estimate', () => {
  const r = prioritize(coverage, { entries: [assessment('transfer', { expires_at: now.toISOString() })] }, now);
  const row = r.opportunities.find(t => t.task === 'transfer');
  assert.equal(row.state, 'inspect');
  assert.equal(row.estimated_minutes, null);
  assert.equal(row.assessment_stale, true);
  assert.equal(row.estimated_delta_pp_per_hour, null);
  assert.deepEqual(row.evidence, []);
  assert.notEqual(row.next_step, 'Execute and verify');
});

test('expiry preserves waiting reasons instead of promoting unresolved work to inspection', () => {
  const prior = assessment('start', { state: 'wait', expires_at: now.toISOString(),
    next_step: 'Resume only after real delivery evidence is available' });
  const before = JSON.stringify(prior);
  const result = prioritize(coverage, { entries: [prior] }, now);
  const row = result.opportunities.find(candidate => candidate.task === 'start');
  assert.equal(row.state, 'wait');
  assert.equal(row.assessment_stale, true);
  assert.equal(row.last_assessed_at, prior.observed_at);
  assert.equal(row.estimated_minutes, null);
  assert.equal(row.estimated_delta_pp_per_hour, null);
  assert.equal(row.next_step, prior.next_step);
  assert.deepEqual(row.evidence, prior.evidence);
  assert.equal(JSON.stringify(prior), before);
});

test('an expired deferral remains deferred without a new assessment', () => {
  const result = prioritize(coverage, { entries: [assessment('start', {
    state: 'defer', expires_at: now.toISOString(), next_step: 'Wait for a relevant business need',
  })] }, now);
  const row = result.opportunities.find(candidate => candidate.task === 'start');
  assert.equal(row.state, 'defer');
  assert.equal(row.assessment_stale, true);
  assert.equal(row.estimated_delta_pp_per_hour, null);
});

test('a new act assessment can resume held work but cannot override physical boundaries', () => {
  const result = prioritize(coverage, { entries: [assessment('start'), assessment('physical')] }, now);
  const resumed = result.opportunities.find(candidate => candidate.task === 'start');
  const boundary = result.opportunities.find(candidate => candidate.task === 'physical');
  assert.equal(resumed.state, 'act');
  assert.ok(resumed.estimated_delta_pp_per_hour > 0);
  assert.equal(boundary.state, 'boundary');
  assert.equal(boundary.estimated_delta_pp_per_hour, null);
});

test('no held task can echo a conflicting execution instruction or its time estimate', () => {
  const holds = Object.keys(BLOCKERS).filter(k=>BLOCKERS[k].klass !== 'reachable').map(blocker=>({blocker}));
  holds.push({blocker:'not_started', unlock:'impl_analog'},
    {blocker:'external_data', blocked_on:[{file:'data/does-not-exist.json'}]});
  for (const hold of holds) {
    const doc=structuredClone(coverage);
    Object.assign(doc.tasks[1],hold);
    const prior=assessment('transfer');
    const row=prioritize(doc,{entries:[prior]},now).opportunities.find(r=>r.task==='transfer');
    assert.notEqual(row.state,'act',hold.blocker);
    assert.notEqual(row.next_step,prior.next_step,hold.blocker);
    assert.ok(row.next_step.trim().length);
    assert.equal(row.estimated_minutes,null);
    assert.equal(row.estimated_delta_pp_per_hour,null);
    assert.deepEqual(row.evidence,prior.evidence);
  }
});

test('fresh waiting work never claims immediately executable score per hour', () => {
  const result = prioritize(coverage, { entries: [assessment('transfer', { state: 'wait', estimated_minutes: 1 })] }, now);
  const row = result.opportunities.find(candidate => candidate.task === 'transfer');
  assert.equal(row.estimated_minutes, 1);
  assert.equal(row.estimated_delta_pp_per_hour, null);
  assert.ok(row.potential.delta_pp > 0);
});

test('fresh act assessments cannot override unmet inventory prerequisites', () => {
  const doc = structuredClone(coverage);
  doc.tasks[1].blocked_on = [{ file: 'data/does-not-exist.json', path: 'count', atLeast: 28 }];
  const r = prioritize(doc, { entries: [assessment('transfer')] }, now);
  const row = r.opportunities.find(t => t.task === 'transfer');
  assert.equal(row.state, 'wait');
  assert.equal(row.unmet_prerequisites.length, 1);
});

test('malformed inventory prerequisites cannot disappear into an act recommendation', () => {
  for (const blocked_on of ['invalid', {}, 28]) {
    const doc = structuredClone(coverage);
    doc.tasks[1].blocked_on = blocked_on;
    assert.throws(() => prioritize(doc, { entries: [assessment('transfer')] }, now), /Invalid inventory prerequisites/);
  }
});

function withPrerequisite(unlock, run) {
  const inventory = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/automation-coverage.json')));
  const original = inventory.tasks.find(t => t.unlock === unlock);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prerequisite-'));
  try {
    const [pred] = structuredClone(original.blocked_on);
    const key = pred.file ? 'file' : 'dir';
    const location = path.join(root, pred[key]);
    fs.mkdirSync(key === 'dir' ? location : path.dirname(location), { recursive: true });
    pred[key] = path.relative(ROOT, location);
    run({ ...task('candidate', original.executor, original.blocker), unlock, blocked_on: [pred] }, location);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('dispatch materials need the unrounded target and the same inventory, and cannot authorize a send', () => {
  withPrerequisite('pr_dispatch_verified', (candidate, file) => {
    const doc = { tasks: [...Array.from({ length: 49 }, (_, i) => task('done-' + i, 'ai_autonomous')), candidate] };
    const manifest = () => ({
      target_ai_execution_rate: OWNER_TARGET_AI_EXECUTION_RATE, target_comparison: 'strictly_greater',
      snapshot: capture(doc, 'a'.repeat(40), now.toISOString()),
    });
    const check = (value, ready) => {
      fs.writeFileSync(file, JSON.stringify(value));
      const result = stillBlocked(candidate, { coverage: doc, now });
      assert.equal(result.materials_satisfied, ready);
      assert.equal(result.satisfied, false);
      const [row] = prioritize(doc, { entries: [assessment('candidate')] }, now).opportunities;
      assert.equal(row.materials_satisfied, ready);
      assert.equal(row.state, ready ? 'inspect' : 'wait');
      assert.equal(row.estimated_minutes, null);
      assert.equal(row.estimated_delta_pp_per_hour, null);
      assert.equal(row.remaining_verification, UNLOCKS.pr_dispatch_verified.needs);
      assert.doesNotMatch(row.next_step, /Execute and verify/);
    };
    const exact = manifest();
    assert.equal(exact.snapshot.ai_execution_rate, 0.98);
    check(exact, false);
    doc.tasks.push(task('another', 'ai_autonomous'));
    const passed = manifest();
    check(passed, true);
    check({ ...passed, snapshot: { ...passed.snapshot, observed_at: '2026-09-08T07:00:00Z' } }, true);
    check({ ...passed, target_comparison: 'at_least' }, false);
    check({ ...passed, target_ai_execution_rate: 0.97 }, false);
    for (const patch of [{ ai_execution_rate: 0.99 }, { ai_executes: 51 }, { doing: 0 },
      { counts: {} }, { source_commit: 'invalid' }, { source_commit: ['a'.repeat(40)] },
      { inventory: 'b'.repeat(64) }, { observed_at: null }, { observed_at: '2026-09-09' },
      { observed_at: '2026-09-08T06:59:59Z' }, { observed_at: '2026-09-09T07:00:01Z' }]) {
      check({ ...passed, snapshot: { ...passed.snapshot, ...patch } }, false);
    }
    doc.tasks[0].executor = 'ai_executes_gated';
    check(passed, false); // Same ratio with a changed executor.
    check(manifest(), true);
  });
});

test('ASC terms require a populated column on the latest dated download or discovery report', () => {
  withPrerequisite('asc_search_terms', (candidate, dir) => {
    const doc = { tasks: [task('done', 'ai_autonomous'), candidate] };
    const report = 'App Downloads Standard', date = '2026-09-08';
    const record = { report, processing_date: date, row_count: 6,
      columns: ['Date', 'Source Type', 'Territory', 'Search Term'] };
    const snapshot = { date, fetched_at: date + 'T16:00:00Z', available_reports: [report], reports: [record] };
    const file = path.join(dir, date + '.json');
    const check = ready => {
      const result = stillBlocked(candidate, { now });
      assert.equal(result.materials_satisfied, ready);
      assert.equal(result.satisfied, false);
      const [row] = prioritize(doc, { entries: [assessment('candidate')] }, now).opportunities;
      assert.equal(row.state, ready ? 'inspect' : 'wait');
      assert.equal(row.estimated_delta_pp_per_hour, null);
      assert.equal(row.remaining_verification, UNLOCKS.asc_search_terms.needs);
    };
    fs.writeFileSync(path.join(dir, 'README.md'), 'Missing Search Term column');
    fs.writeFileSync(path.join(dir, 'export.json'), JSON.stringify(snapshot));
    check(false);
    for (const patch of [{ reports: [], available_reports: ['Search Term'] },
      { reports: [{ ...record, columns: ['Search Term Count'] }] },
      { reports: [{ ...record, row_count: 0 }] }, { reports: [{ ...record, row_count: '6' }] },
      { reports: [{ ...record, columns: ['Search Term'] }] }, { reports: [record, record] },
      { reports: [{ ...record, columns: [...record.columns, 'Search Term'] }] },
      { reports: [{ ...record, processing_date: '2026-09-09' }] },
      { date: '2026-09-07' }, { available_reports: [] }, { fetched_at: date }, { fetched_at: '2026-09-10T16:00:00Z' }]) {
      fs.writeFileSync(file, JSON.stringify({ ...snapshot, ...patch }));
      check(false);
    }
    for (const name of ['Spotlight Query Performance', 'Apple Ads', 'Visual Intelligence Image Search Usage',
      'App Store Purchases Standard', report, 'App Store Discovery and Engagement Detailed']) {
      fs.writeFileSync(file, JSON.stringify({ ...snapshot, available_reports: [name],
        reports: [{ ...record, report: name }] }));
      check([report, 'App Store Discovery and Engagement Detailed'].includes(name));
    }
    const latest = path.join(dir, '2026-09-09.json');
    fs.writeFileSync(latest, JSON.stringify({ date: '2026-09-09', reports: [] }));
    check(false);
    fs.writeFileSync(latest, '{');
    assert.throws(() => stillBlocked(candidate, { now }), /2026-09-09\.json/);
    fs.unlinkSync(latest);
    fs.symlinkSync(file, latest);
    assert.throws(() => stillBlocked(candidate, { now }), /2026-09-09\.json/);
  });
});

function withRevenueMaterials(covered_days, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'priorities-materials-'));
  const file = path.join(root, 'series.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ covered_days,
      ai_cost_allocation: 'unknown', acquisition_denominator: 'unknown', cohort_history_complete: false }));
    const doc = structuredClone(coverage);
    for (const index of [1, 2]) Object.assign(doc.tasks[index], {
      blocker: 'external_data', unlock: 'revenue_28d',
      blocked_on: [{ ...UNLOCKS.revenue_28d.satisfied_when[0], file: path.relative(ROOT, file) }],
    });
    run(doc);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('unmet 28-day observation materials remain waiting despite fresh act assessments', () => {
  for (const days of [20, 27]) withRevenueMaterials(days, doc => {
    const before = JSON.stringify(doc);
    const result = prioritize(doc, { entries: [assessment('transfer'), assessment('start')] }, now);
    for (const row of result.opportunities.filter(candidate => ['transfer', 'start'].includes(candidate.task))) {
      assert.equal(row.state, 'wait');
      assert.equal(row.prerequisite_scope, 'materials_only');
      assert.equal(row.materials_satisfied, false);
      assert.equal(row.unmet_prerequisites.length, 1);
      assert.equal(row.estimated_delta_pp_per_hour, null);
    }
    assert.equal(JSON.stringify(doc), before);
  });
});

test('28-day materials require inspection of the remaining business conditions before acting', () => {
  withRevenueMaterials(28, doc => {
    const before = JSON.stringify(doc), counts = executionPlan(doc).current;
    const result = prioritize(doc, { entries: [assessment('transfer'), assessment('start')] }, now);
    for (const row of result.opportunities.filter(candidate => ['transfer', 'start'].includes(candidate.task))) {
      assert.equal(row.state, 'inspect');
      assert.equal(row.materials_satisfied, true);
      assert.equal(row.prerequisite_scope, 'materials_only');
      assert.deepEqual(row.unmet_prerequisites, []);
      assert.equal(row.remaining_verification, UNLOCKS.revenue_28d.needs);
      assert.ok(row.next_step.includes(UNLOCKS.revenue_28d.needs));
      assert.notEqual(row.next_step, 'Execute and verify');
      assert.equal(row.estimated_delta_pp_per_hour, null);
    }
    assert.deepEqual(result.current, counts);
    assert.equal(JSON.stringify(doc), before);
  });
});

test('fulfilled observation materials preserve explicit waiting, deferral and boundaries', () => {
  withRevenueMaterials(28, doc => {
    for (const state of ['wait', 'defer']) for (const expires_at of ['2026-09-10T06:00:00Z', now.toISOString()]) {
      const prior = assessment('transfer', { state, expires_at, next_step: 'Keep the existing hold until new evidence' });
      const row = prioritize(doc, { entries: [prior] }, now).opportunities.find(candidate => candidate.task === 'transfer');
      assert.equal(row.state, state);
      assert.equal(row.next_step, prior.next_step);
      assert.deepEqual(row.evidence, prior.evidence);
      assert.equal(row.estimated_delta_pp_per_hour, null);
    }
    Object.assign(doc.tasks[1], { blocker: 'physical_human' });
    const boundary = prioritize(doc, { entries: [assessment('transfer')] }, now)
      .opportunities.find(candidate => candidate.task === 'transfer');
    assert.equal(boundary.state, 'boundary');
    assert.equal(boundary.estimated_delta_pp_per_hour, null);
  });
});

test('complete prerequisites retain their existing act recommendation and effort score', () => {
  const doc = structuredClone(coverage);
  Object.assign(doc.tasks[1], { blocker: 'external_data', unlock: 'company_facts',
    blocked_on: [{ file: 'scripts/execution-priorities.mjs' }] });
  const before = JSON.stringify(doc);
  const row = prioritize(doc, { entries: [assessment('transfer')] }, now)
    .opportunities.find(candidate => candidate.task === 'transfer');
  assert.equal(row.prerequisite_scope, 'complete');
  assert.equal(row.materials_satisfied, true);
  assert.equal(row.state, 'act');
  assert.equal(row.next_step, 'Execute and verify');
  assert.ok(row.estimated_delta_pp_per_hour > 0);
  assert.equal(row.remaining_verification, null);
  assert.equal(JSON.stringify(doc), before);
});

test('effort sorts eligible work without hiding low impact or unknown tasks', () => {
  const r = prioritize(coverage, { entries: [assessment('transfer', { estimated_minutes: 180 }),
    assessment('start', { estimated_minutes: 10 })] }, now);
  assert.equal(r.opportunities[0].task, 'start');
  assert.equal(r.opportunities.length, 3);
});

test('invalid estimates, forged dates, missing tasks and duplicate identities are rejected', () => {
  for (const entries of [[assessment('absent')], [assessment('transfer'), assessment('transfer')],
    [assessment('transfer', { estimated_minutes: 0 })], [assessment('transfer', { evidence: [] })],
    [assessment('transfer', { observed_at: '2027-01-01' })], [assessment('transfer', { expires_at: 'invalid' })]]) {
    assert.throws(() => prioritize(coverage, { entries }, now));
  }
});

test('evidence must reference a real repository file', () => {
  for (const evidence of ['x', [null], [' '], ['missing.md'], ['../outside.md'], ['/tmp/source.md']]) {
    assert.throws(() => prioritize(coverage, { entries: [assessment('transfer', { evidence })] }, now));
  }
  assert.throws(() => prioritize(coverage, {}, now));
});

const dispatch = (executor = 'human_only') => ({ area: '③ 自律型マーケティング',
  task: 'PR TIMES への配信操作', executor, blocker: 'verification_pending' });
const consent = () => ({ area: '⑪ データ・プライバシー', task: '収集同意',
  executor: 'ai_proposes', blocker: 'human_consent' });
const goalInventory = () => ({ tasks: [
  ...Array.from({ length: 156 }, (_, i) => task(`done${i}`, 'ai_executes_gated')),
  ...Array.from({ length: 21 }, (_, i) => task(`transfer${i}`, 'human_only')),
  consent(), dispatch(),
  ...Array.from({ length: 20 }, (_, i) => task(`new${i}`, 'nobody')),
  ...Array.from({ length: 4 }, (_, i) => task(`excluded${i}`, 'intentional_no')),
] });

test('consent and deferred dispatch remain held under the owner-revised 98% goal', () => {
  const doc = goalInventory(), before = JSON.stringify(doc);
  const r = prioritize(doc, { entries: [] }, now), bound = r.pre_dispatch_upper_bound;
  assert.equal(r.current.ai_executes, 156);
  assert.equal(r.current.doing, 179);
  assert.equal(bound.numerator, 197);
  assert.equal(bound.denominator, 199);
  assert.equal(bound.target_exceeds_upper_bound, false);
  assert.deepEqual(new Set(bound.held_tasks.map(t => t.reason)), new Set(['human_consent', 'dispatch_after_target']));
  assert.equal(JSON.stringify(doc), before);
});

test('an executed release changes the bound only through actual inventory status', () => {
  const doc = goalInventory();
  doc.tasks.find(t => t.task === 'PR TIMES への配信操作').executor = 'ai_executes_gated';
  const bound = prioritize(doc, { entries: [] }, now).pre_dispatch_upper_bound;
  assert.equal(bound.numerator, 198);
  assert.equal(bound.denominator, 199);
  assert.equal(bound.target_exceeds_upper_bound, false);
  assert.equal(bound.held_tasks.length, 1);
});

test('197 of 198 exceeds the new target although it fell below the old target', () => {
  const doc = goalInventory();
  doc.tasks.find(t => t.task === 'PR TIMES への配信操作').executor = 'ai_executes_gated';
  doc.tasks.splice(doc.tasks.findIndex(t => t.task === 'new0'), 1);
  const bound = prioritize(doc, { entries: [] }, now).pre_dispatch_upper_bound;
  assert.equal(bound.numerator, 197);
  assert.equal(bound.denominator, 198);
  assert.equal((bound.rate * 100).toFixed(1), '99.5');
  assert.equal(bound.target_exceeds_upper_bound, false);
});

test('an optimistic bound of exactly 98% cannot reach a strictly greater target', () => {
  const doc = { tasks: [...Array.from({ length: 98 }, (_, i) => task(`done-${i}`, 'ai_autonomous')), consent(), dispatch()] };
  const bound = prioritize(doc, { entries: [] }, now).pre_dispatch_upper_bound;
  assert.equal(bound.rate, 0.98);
  assert.equal(bound.target_exceeds_upper_bound, true);
});

test('a held unstarted task does not inflate the active-task denominator', () => {
  const doc = { tasks: [task('done', 'ai_autonomous'), consent(),
    dispatch('nobody'), task('start', 'nobody'), task('excluded', 'intentional_no')] };
  const bound = prioritize(doc, { entries: [] }, now).pre_dispatch_upper_bound;
  assert.equal(bound.numerator, 2);
  assert.equal(bound.denominator, 3);
  assert.equal(bound.held_tasks.length, 2);
});

test('the optimistic bound does not claim that relaxed physical boundaries are executable', () => {
  const r = prioritize(coverage, { entries: [] }, now);
  assert.equal(r.pre_dispatch_upper_bound.rate, 1);
  assert.equal(r.pre_dispatch_upper_bound.target_exceeds_upper_bound, false);
  assert.equal(r.opportunities.find(t => t.task === 'physical').state, 'boundary');
  assert.ok(r.classified_ceiling.rate < r.pre_dispatch_upper_bound.rate);
});

test('the two-task bound stays optimistic about other consent and credential boundaries', () => {
  const doc = goalInventory();
  const another = doc.tasks.find(t => t.task === 'transfer0');
  another.blocker = 'human_consent';
  const r = prioritize(doc, { entries: [] }, now);
  assert.equal(r.pre_dispatch_upper_bound.numerator, 197);
  assert.equal(r.pre_dispatch_upper_bound.held_tasks.length, 2);
  assert.equal(r.opportunities.find(t => t.task === 'transfer0').state, 'boundary');
});

const constrainedGoalInventory = () => {
  const doc = goalInventory();
  Object.assign(doc.tasks.find(task => task.task === 'transfer0'), {
    area: '⑬ アナログ領域', task: 'イベント: 現地設営・接客・実施', blocker: 'physical_human',
  });
  Object.assign(doc.tasks.find(task => task.task === 'transfer1'), {
    area: '⑬ アナログ領域', task: '人事: 採用・解雇・評価・健康情報の判断', blocker: 'physical_human',
  });
  return doc;
};

test('human execution cannot be borrowed to make the pre-dispatch goal appear feasible', () => {
  const doc = constrainedGoalInventory(), before = JSON.stringify(doc);
  const result = prioritize(doc, { entries: [] }, now);
  const bound = result.pre_dispatch_execution_bound;
  assert.equal(bound.numerator, 195);
  assert.equal(bound.denominator, 199);
  assert.equal(bound.rate, 195 / 199);
  assert.equal((bound.rate * 100).toFixed(1), '98.0');
  assert.equal(bound.target_exceeds_upper_bound, true);
  assert.deepEqual(new Set(bound.held_tasks.map(task => task.reason)), new Set([
    'human_consent', 'dispatch_after_target', 'physical_event_execution', 'human_employment_decision',
  ]));
  assert.equal(result.pre_dispatch_upper_bound.numerator, 197);
  assert.equal(result.pre_dispatch_upper_bound.target_exceeds_upper_bound, false);
  assert.equal(JSON.stringify(doc), before);
});

test('no number of the existing unstarted tasks can escape four retained active tasks', () => {
  const doc = constrainedGoalInventory();
  const result = prioritize(doc, { entries: [] }, now);
  const bound = result.pre_dispatch_execution_bound;
  const held = new Set(bound.held_tasks.map(task => task.task_index));
  const activeTransfers = result.opportunities.filter(task => task.executor !== 'nobody' && !held.has(task.task_index)).length;
  for (let started = 0; started <= result.not_started; started += 1) {
    const best = (result.current.ai_executes + activeTransfers + started) / (result.current.doing + started);
    assert.ok(best <= bound.rate);
    assert.ok(best < result.target_ai_execution_rate);
  }
});

test('the deferred release is not advance credit even if it would cross the threshold afterward', () => {
  const doc = constrainedGoalInventory();
  assert.equal(prioritize(doc, { entries: [] }, now).pre_dispatch_execution_bound.target_exceeds_upper_bound, true);
  doc.tasks.find(task => task.task === 'PR TIMES への配信操作').executor = 'ai_executes_gated';
  const after = prioritize(doc, { entries: [] }, now).pre_dispatch_execution_bound;
  assert.equal(after.numerator, 196);
  assert.equal(after.denominator, 199);
  assert.equal(after.target_exceeds_upper_bound, false);
  assert.equal(after.held_tasks.length, 3);
});

test('planning or document assistance does not hold or replace the distinct human-execution tasks', () => {
  const doc = constrainedGoalInventory();
  Object.assign(doc.tasks.find(task => task.task === 'new0'), {
    area: '⑬ アナログ領域', task: 'イベント: 候補選定・見積比較・発注・リード集計',
  });
  Object.assign(doc.tasks.find(task => task.task === 'new1'), {
    area: '⑬ アナログ領域', task: '人事: 募集・候補抽出・日程調整・書類作成',
  });
  const bound = prioritize(doc, { entries: [] }, now).pre_dispatch_execution_bound;
  assert.equal(bound.numerator, 195);
  assert.equal(bound.held_tasks.length, 4);
});

test('an unstarted held human task does not invent an active denominator', () => {
  const doc = constrainedGoalInventory();
  doc.tasks.find(task => task.task === 'イベント: 現地設営・接客・実施').executor = 'nobody';
  const bound = prioritize(doc, { entries: [] }, now).pre_dispatch_execution_bound;
  assert.equal(bound.numerator, 195);
  assert.equal(bound.denominator, 198);
});

test('full execution requires every current transfer even after starting all idle tasks', () => {
  const copy = structuredClone(coverage);
  const plan = fullExecutionPlan(coverage);
  assert.equal(plan.comparison, 'equal_to');
  assert.equal(plan.achieved, false);
  assert.equal(plan.active_remaining, 2);
  assert.equal(plan.active_outside_reachable, 1);
  assert.deepEqual(plan.active_by_blocker, { not_started: 1, physical_human: 1 });
  assert.deepEqual(plan.scenarios.map(r => [r.active_transfers_required, r.numerator, r.denominator,
    r.within_classified_reachable]), [[2, 3, 3, false], [2, 4, 4, false]]);
  assert.deepEqual(coverage, copy);
  const done = fullExecutionPlan({ tasks: [task('a', 'ai_autonomous'), task('b', 'ai_executes_gated'),
    task('c', 'nobody'), task('d', 'intentional_no')] });
  assert.equal(done.achieved, true);
  assert.equal(done.scenarios[0].total_changes, 0);
  assert.deepEqual(done.active_by_blocker, {});
  assert.throws(() => fullExecutionPlan({ tasks: [task('a', 'nobody')] }));
  assert.throws(() => fullExecutionPlan({ tasks: [task('a', 'human_only', 'constructor')] }));
  assert.throws(() => executionPlan(coverage, 1));
  assert.equal(executionPlan(coverage, 0.98).comparison, 'strictly_greater_than');
});

test('active execution can reach 100% while overall automation still has unstarted work', () => {
  const doc = { tasks: [task('done', 'ai_autonomous'), task('start', 'nobody'),
    task('scope', 'intentional_no')] };
  const first = fullExecutionPlan(doc);
  assert.equal(first.achieved, true);
  assert.deepEqual(first.overall_automation, {
    metric: 'overall_automation_rate', numerator: 1, denominator: 2, rate: 0.5,
    remaining: 1, achieved: false, buckets: { reachable: 1, owner_only: 0, never: 0 },
    classified_pre_dispatch_bound: { numerator: 2, denominator: 2, rate: 1 },
  });
  doc.tasks[1].executor = 'ai_executes_gated';
  const finished = fullExecutionPlan(doc);
  assert.equal(finished.achieved, true);
  assert.equal(finished.overall_automation.achieved, true);
  assert.equal(finished.overall_automation.remaining, 0);
  assert.equal(finished.overall_automation.denominator, 2);
});

test('a verified start and transfer have equal overall credit but different active gains', () => {
  const result = prioritize(coverage, {entries: []}, now);
  const potential = name => result.opportunities.find(t => t.task === name).potential;
  const a = potential('transfer'), b = potential('start');
  assert.ok(a.delta_pp > b.delta_pp);
  for (const p of [a, b]) {
    assert.equal(p.overall_delta_pp, 25);
    assert.equal(p.overall_automation_rate, 0.5);
  }
  assert.deepEqual(result.overall_automation, fullExecutionPlan(coverage).overall_automation);
  assert.equal(result.overall_automation.remaining, 3);
  assert.equal(result.overall_automation.rate, 0.25);
});

test('both pre-dispatch projections hold back publication, policy and consent', () => {
  const doc = {tasks: [task('auto', 'ai_autonomous'),
    {...task('dispatch', 'human_only'), unlock:'pr_dispatch_verified'},
    task('transfer', 'ai_proposes'), task('start', 'nobody'),
    task('owner', 'nobody', 'policy_boundary'), task('consent', 'ai_proposes', 'human_consent')]};
  const plan = fullExecutionPlan(doc), all = plan.overall_automation;
  assert.deepEqual(all.buckets, {reachable: 3, owner_only: 1, never: 1});
  assert.deepEqual(all.buckets, analyse(doc).buckets);
  assert.deepEqual(all.classified_pre_dispatch_bound, {numerator: 3, denominator: 6, rate: 0.5});
  assert.equal(plan.classified_pre_dispatch_bound.numerator, 3);
  assert.equal(plan.classified_pre_dispatch_bound.denominator, 5);
  assert.equal(planTo(doc, 1).remaining_after_classified_transfers, 2);
  assert.equal(planTo(doc, 0.5).remaining_after_classified_transfers, 0);
});

test('overall plan discloses a shortfall even if every classified candidate were to complete', () => {
  const args = ['scripts/autonomy-gap.mjs','--plan','--target','100'];
  const run = more => execFileSync(process.execPath, [...args, ...more], {cwd: ROOT, encoding:'utf8'});
  const result = JSON.parse(run(['--json']));
  const lines = run([]);
  assert.equal(result.remaining_after_classified_transfers, result.denominator - result.ceiling);
  if (result.ceiling < result.denominator) {
    assert.ok(lines.includes('現行分類では目標未達'));
    assert.ok(lines.includes(`あと${result.denominator - result.ceiling}件不足`));
  }
  assert.doesNotMatch(lines, /目標に届かせるのに要る|手数ゼロで届く|機械と時間だけで|までの最短路/);
});

test('the 100 percent CLI uses the original inventory without rounding or giving publication credit', () => {
  const command = ['scripts/autonomy-gap.mjs', '--execution-plan', '--target'];
  const run = target => JSON.parse(execFileSync(process.execPath, [...command, target, '--json'],
    { cwd: ROOT, encoding: 'utf8' }));
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/automation-coverage.json')));
  const result = run('100');
  assert.deepEqual(result, JSON.parse(JSON.stringify(fullExecutionPlan(doc))));
  assert.equal(result.active_remaining, result.current.doing - result.current.ai_executes);
  assert.ok(result.scenarios.every(r => r.active_transfers_required === result.active_remaining));
  assert.deepEqual(run('98'), JSON.parse(JSON.stringify(executionPlan(doc, 0.98))));
  for (const invalid of ['0', '101', 'NaN', 'Infinity']) {
    assert.throws(() => execFileSync(process.execPath, [...command, invalid], { cwd: ROOT, stdio: 'pipe' }));
  }
});

test('pre-dispatch bound respects every non-reachable blocker, including held idle rows', () => {
  const doc = { tasks: [task('done', 'ai_autonomous'), task('move', 'ai_proposes'), dispatch(),
    task('start', 'nobody'), task('no', 'intentional_no'), consent(),
    task('physical', 'human_only', 'physical_human'), task('policy', 'human_only', 'policy_boundary'),
    task('idle blocked', 'nobody', 'structural'), task('idle small', 'nobody', 'statistical_power')] };
  const before = structuredClone(doc);
  const r = prioritize(doc, { entries: [] }, now);
  const bound = { numerator: 3, denominator: 7, rate: 3/7, transfers: 1, starts: 1, held_active: 4, held_unstarted: 2 };
  assert.deepEqual(r.classified_pre_dispatch_bound, { ...bound, target_exceeds_upper_bound: true });
  assert.deepEqual(fullExecutionPlan(doc).classified_pre_dispatch_bound, bound);
  assert.equal(r.classified_ceiling.numerator, 4);
  assert.ok(r.pre_dispatch_upper_bound.rate > bound.rate);
  assert.deepEqual(doc, before);
});

test('a renamed dispatch stays held by its unlock, including a fresh act suggestion at exactly 98%', () => {
  const doc = { tasks: [...Array.from({ length: 49 }, (_, i) => task('done' + i, 'ai_executes_gated')),
    { ...task('dispatch renamed', 'human_only', 'verification_pending'), unlock: 'pr_dispatch_verified' }] };
  const run = () => prioritize(doc, { entries: [assessment('dispatch renamed')] }, now);
  let r = run();
  assert.equal(r.current.ai_execution_rate, 0.98);
  assert.equal(r.opportunities[0].state, 'wait');
  assert.equal(r.opportunities[0].estimated_delta_pp_per_hour, null);
  assert.doesNotMatch(r.opportunities[0].next_step, /Execute and verify/);
  assert.equal(r.classified_pre_dispatch_bound.rate, 0.98);
  assert.equal(r.classified_pre_dispatch_bound.target_exceeds_upper_bound, true);
  assert.equal(r.pre_dispatch_with_handover.missing_transfers, 1);
  assert.equal(r.pre_dispatch_with_handover.target_exceeds_upper_bound, true);
  doc.tasks.push(task('verified', 'ai_autonomous'));
  r = run();
  assert.equal(r.classified_pre_dispatch_bound.numerator, 50);
  assert.equal(r.classified_pre_dispatch_bound.target_exceeds_upper_bound, false);
  assert.equal(r.classified_pre_dispatch_bound.held_active, 1);
  assert.equal(r.pre_dispatch_with_handover.missing_transfers, 0);
  assert.equal(r.pre_dispatch_with_handover.target_exceeds_upper_bound, false);
  doc.tasks[49].executor = 'ai_executes_gated';
  const finished = fullExecutionPlan(doc);
  assert.equal(finished.achieved, true);
  assert.equal(finished.classified_pre_dispatch_bound.held_active, 0);
  assert.equal(finished.classified_pre_dispatch_bound.rate, 1);
  assert.deepEqual(finished.pre_dispatch_with_handover, finished.classified_pre_dispatch_bound);
});

test('hypothetical handover includes owner decisions but excludes dispatch, consent and structural gaps', () => {
  const doc = { tasks: [task('done', 'ai_autonomous'), task('move', 'ai_proposes'),
    task('start', 'nobody'), task('owner transfer', 'human_only', 'policy_boundary'),
    task('owner start', 'nobody', 'policy_boundary'), consent(), task('physical', 'human_only', 'physical_human'),
    task('small', 'nobody', 'statistical_power'), task('excluded', 'intentional_no'),
    { ...dispatch(), blocker: 'policy_boundary' }] };
  const before = structuredClone(doc);
  const r = prioritize(doc, { entries: [] }, now);
  assert.deepEqual(r.pre_dispatch_with_handover, { numerator: 5, denominator: 8, rate: 5/8,
    transfers: 2, starts: 2, held_active: 3, held_unstarted: 1, active_transfers_required: 5,
    missing_transfers: 3, target_exceeds_upper_bound: true });
  assert.equal(r.classified_pre_dispatch_bound.numerator, 3);
  assert.equal(r.overall_automation.numerator, 1);
  assert.equal(r.overall_automation.denominator, 9);
  assert.deepEqual(doc, before);
  doc.tasks.at(-1).executor = 'nobody';
  const idle = fullExecutionPlan(doc).pre_dispatch_with_handover;
  assert.equal(idle.held_unstarted, 2);
  assert.equal(idle.starts, 2);
  assert.equal(idle.denominator, 7);
});

test('a deferred dispatch in idle work is held out of both sides of the projection', () => {
  const doc = { tasks: [task('done','ai_autonomous'), dispatch('nobody'), task('move','ai_proposes'), consent()] };
  const p = fullExecutionPlan(doc);
  assert.deepEqual(p.classified_pre_dispatch_bound, { numerator: 2, denominator: 3, rate: 2/3,
    transfers: 1, starts: 0, held_active: 1, held_unstarted: 1 });
  assert.equal(p.achieved, false);
});
