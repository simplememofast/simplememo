import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collectAsc } from './company-data.mjs';
import { executionInputs, executionInputMaterial, executionInputReport } from './company-execution-inputs.mjs';
import { operatingCosts } from './company-operating-costs.mjs';
import { mirrorFrom } from '../scripts/revenue-series.mjs';

const now = new Date('2026-04-09T16:00:00.000Z');
const sha = data => createHash('sha256').update(data).digest('hex');
const revision = 'a'.repeat(40);
const at = '2026-04-08T00:00:00Z';
const purchase = { app_id: '6758438948', report: 'App Store Purchases Standard' };
const first = '2026-03-01', last = '2026-03-31', processed = '2026-04-03';
const id = '00112233-4567-4567-8123-123456789abc';
const archive = 'data/revenue/period-instances/monthly/' + id + '.json';
const status = 'data/asc/status.json', latest = 'data/revenue/periods/latest.json';
const retrieval = 'data/revenue/period-retrieval.json', series = 'data/revenue/series.json';
const runtime = 'SimpleMemo/CaptureAdmissionRuntime.swift', flags = 'SimpleMemo/FeatureFlags.swift';

function fixture(t) {
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'operating-inputs-'));
  t.after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));
  const dir = path.join(stateRoot, 'data/asc');
  const local = file => path.join(dir, path.basename(file));
  const change = (name, update) => {
    const value = JSON.parse(fs.readFileSync(local(name)));
    update(value);
    fs.writeFileSync(local(name), JSON.stringify(value, null, 2) + '\n');
  };
  const totals = { proceeds_usd: '-9.41', purchases: -1, sales_usd: '-12.01' };
  // Sorted producer keys. Independently hash the calendar archive before
  // constructing the materialized view, whose key order may be different.
  const days = { [first]: { groups: [{ metrics: totals, source: 'fixture' }], metrics: totals } };
  const aggregate = sha(JSON.stringify(days));
  const month = { from: first, to: last, calendar_days: 31, state: 'complete', totals,
    provenance: { state: 'observed', processing_date: processed, instance_id: id,
      aggregates_sha256: aggregate, values: { metrics: totals, groups: days[first].groups } },
    daily_comparison: { state: 'incomplete', complete_observed_days: 28, observed_days: 29,
      missing_dates: [first], conflicting_dates: [last], provisional_dates: ['2026-03-29'] } };
  const dates = Array.from({ length: 28 }, (_, i) => '2026-03-' + String(i + 1).padStart(2, '0'));
  const files = {
    [status]: { fetched_at: at, state: 'partial', date: '2026-04-08',
      available_reports: ['Spotlight Query Performance ', 'Visual Intelligence Image Search Usage', 'Page Views'] },
    'data/appstore/asc-metrics.json': {}, 'data/asc-release-health/app-crashes.json': {},
    [flags]: 'enum FeatureFlags {\n static let analyticsEventEnabled: Bool = false\n static let captureObservationEnabled: Bool = false\n}',
    [runtime]: 'enum CaptureUsagePurposeGate {\n static let permitsNewMeasurement = false\n}',
    [archive]: { ...purchase, schema: 'asc_purchases_instance_v1', granularity: 'MONTHLY', instance_id: id,
      processing_date: processed, aggregates_sha256: aggregate, days },
    [latest]: { ...purchase, schema: 'asc_purchase_periods_v1', generated_at: at, timezone: 'UTC',
      granularities: { MONTHLY: { instance_count: 3, current: structuredClone(month),
        previous: { from: '2026-02-01', to: '2026-02-28', calendar_days: 28,
          state: 'not_observed', provenance: null, totals: null } } } },
    [retrieval]: { ...purchase, schema: 'asc_purchase_period_retrieval_v1', fetched_at: at,
      granularities: { MONTHLY: { state: 'fetched', instance_count: 1, latest_processing_date: processed } } },
    [series]: { ...purchase, schema: 'asc_revenue_v2', timezone: 'UTC', instance_count: 3, generated_at: at,
      days_for_monthly: 28, monthly_ready: false, covered_days: 27,
      current: { state: 'incomplete', from: dates[0], to: dates.at(-1), complete_observed_days: 27, observed_days: 27,
        missing_dates: [first], provisional_dates: [], conflicting_dates: [],
        daily: Object.fromEntries(dates.map(day => [day, day === first ? null : { state: 'observed', processing_date: processed }])) } },
  };
  const requests = [];
  const run = (name, args) => {
    assert.equal(name, 'git');
    if (args[0] === 'fetch') { assert.deepEqual(args, ['fetch', 'origin', 'main']); return ''; }
    if (args[0] === 'rev-parse') return revision;
    assert.equal(args[0], 'show');
    assert.ok(args[1].startsWith(revision + ':'));
    const file = args[1].slice(41);
    requests.push(file);
    if (!Object.hasOwn(files, file)) throw Error('optional fixture missing');
    return typeof files[file] === 'string' ? files[file] : JSON.stringify(files[file]);
  };
  const collect = () => collectAsc({ stateRoot, now, run });
  const read = options => executionInputs({ stateRoot, now, runs: { runs: [] }, costs: { runs: [] },
    mirror: mirrorFrom(files[series], '2026-04-09'), ...options });
  return { stateRoot, files, collect, read, local, change, requests };
}

test('only a fresh, linked balance-worker sample can guide accounting follow-up', t => {
  const {stateRoot, read} = fixture(t), dir = path.join(stateRoot,'discovery');
  fs.mkdirSync(dir,{mode:0o700});
  const file = name => path.join(dir,name + '.json');
  const write = (name,value) => {
    const bytes = JSON.stringify(value);
    fs.writeFileSync(file(name),bytes,{mode:0o600});
    return sha(bytes);
  };
  const save = ({start=+now-3600000, row={}, sample={}, meta={}, failures=[]}={}) => {
    write('refresh',{failures});
    const raw = [{success:true, results:[{job_name:'freee_balance',cron_expression:'0 1 * * *',
      last_run:start, latest_finished:start+1000, last_no_error:start+1000,
      latest_errors:0, latest_thrown:0, latest_reason:'not-for-reviews readiness=stored',...row}]}];
    const receipt = {schema:'freee_readiness_v2',observed_at:new Date(start).toISOString(),window_days:90,
      complete_audit:false, four_way_reconciliation:'not_performed', expense_rows:1,
      issued_invoice_rows:0,file_rows:0,confirmed_files:0,unknown_attachments:1, ...sample};
    write('cloudflare-cron-health-meta',{profile:'observe',method:'fixed aggregate SELECT',scope_days:30,
      observed_at:now.toISOString(),current_run_evidence_version:1, raw_sha256:write('cloudflare-cron-health',raw),
      readiness_sha256:write('freee-readiness',receipt),...meta});
  };
  assert.deepEqual(read().accounting,{state:'unverified'});
  save();
  const first = read();
  assert.equal(first.accounting.state,'verified_sample');
  assert.equal(first.accounting.next_action,'verify_unknown_expense_attachments');
  assert.equal(first.accounting.complete_audit,false);
  assert.equal(first.gross_profit,null);
  assert.doesNotMatch(JSON.stringify(first),/not-for-reviews|issued_invoice_rows/);
  assert.match(executionInputReport(first).join('\n'),/monthly close remain unverified/);
  save({start:+now-7200000});
  assert.deepEqual(executionInputMaterial(first),executionInputMaterial(read()));
  for (const [sample,action] of [
    [{confirmed_files:1,file_rows:1},'inspect_existing_file_box_documents'],
    [{unknown_attachments:0},'link_supplier_evidence_contract_and_delivery'],
    [{unknown_attachments:0,expense_rows:0},'verify_expense_source_coverage']]) {
    save({sample});
    assert.equal(read().accounting.next_action,action);
    assert.notDeepEqual(executionInputMaterial(first),executionInputMaterial(read()));
  }
  for (const patch of [{start:+now-30*3600000-1},{start:+now},{meta:{profile:'other'}},
    {failures:[{source:'cloudflare-cron-health.json'}]}, {failures:[{source:'freee-readiness.json'}]},
    {row:{latest_reason:'not stored'}},{row:{latest_errors:1}},{sample:{observed_at:at}},
    {sample:{unknown_attachments:2}},{sample:{complete_audit:true}},{sample:{expense_rows:true}},
    {sample:{four_way_reconciliation:'performed'}},{meta:{readiness_sha256:undefined}}]) {
    save(patch);
    assert.deepEqual(read().accounting,{state:'unverified'},JSON.stringify(patch));
  }
  for (const name of ['freee-readiness','cloudflare-cron-health']) {
    save();
    fs.appendFileSync(file(name),' ');
    assert.deepEqual(read().accounting,{state:'unverified'});
  }
  save();
  fs.chmodSync(file('freee-readiness'),0o644);
  assert.deepEqual(read().accounting,{state:'unverified'});
});

function withDownloads(t) {
  const f = fixture(t), s = f.files[status];
  s.reports = [];
  for (const variant of ['Standard', 'Detailed']) {
    const name = 'App Downloads ' + variant;
    const slug = 'app-downloads-' + variant.toLowerCase();
    s.available_reports.push(name);
    s.reports.push({ name, slug, rows: 3, processing_date: processed });
    f.files['data/asc/' + s.date + '/' + slug + '.json'] = { report: name, processing_date: processed,
      row_count: 3, columns: ['Date', 'Territory', 'Source Type', 'Source Info', 'Campaign'],
      breakdown: { 'Search Term': ['must-not-appear-in-a-review'] } };
  }
  return f;
}

test('a new daily ASC column changes review evidence without a new catalog title or an inferred organic query', t => {
  const f = withDownloads(t);
  f.collect();
  const first = f.read();
  assert.deepEqual(first.apple.catalog.download_columns, { standard: 'column_absent', detailed: 'column_absent' });
  const source = f.files['data/asc/2026-04-08/app-downloads-detailed.json'];
  source.columns.push('Search Term');
  f.collect();
  const calls = f.requests.length, next = f.read();
  assert.equal(next.apple.catalog.catalog_sha256, first.apple.catalog.catalog_sha256);
  assert.equal(next.apple.catalog.candidates, 0);
  assert.deepEqual(next.apple.catalog.download_columns, { standard: 'column_absent', detailed: 'inspect_rows' });
  assert.equal(next.apple.catalog.organic_terms, null);
  assert.notDeepEqual(executionInputMaterial(next), executionInputMaterial(first));
  assert.match(executionInputReport(next).join('\n'), /Inspect.*organic/i);
  assert.doesNotMatch(JSON.stringify([next, executionInputReport(next)]), /must-not-appear/);
  assert.equal(f.requests.length, calls);
  source.row_count = f.files[status].reports[1].rows = 5;
  f.collect();
  assert.deepEqual(executionInputMaterial(f.read()), executionInputMaterial(next));
  source.columns = ['Search Term', 'Date', 'Territory'];
  f.collect();
  assert.equal(f.read().apple.catalog.download_columns.detailed, 'missing_dimensions');
  source.row_count = f.files[status].reports[1].rows = 0;
  f.collect();
  assert.equal(f.read().apple.catalog.download_columns.detailed, 'empty_report');
});

test('daily column evidence binds each retained file to the same receipt, date, manifest and original report', t => {
  const f = withDownloads(t);
  const name = 'acquisition-app-downloads-standard.json';
  const receipt = 'site-acquisition.json';
  const result = () => f.read().apple.catalog.download_columns;
  for (const edit of [
    () => f.change(name, v => v.columns.push('Search Term')),
    () => f.change(receipt, v => v.artifacts.pop()),
    () => f.change('receipt.json', v => v.artifacts.push(v.artifacts.find(a => a.path === receipt))),
  ]) {
    f.collect();
    edit();
    const columns = result();
    assert.equal(columns.standard, 'unverified');
    assert.equal(f.read().apple.catalog.state, 'no_title_candidate');
  }
  for (const edit of [
    v => { v.commit = 'b'.repeat(40); },
    v => { v.collected_at = at; },
    v => { v.observed_at = now.toISOString(); },
    v => { v.artifacts[0].path = 'data/asc/2025-04-08/app-downloads-standard.json'; },
    v => { v.artifacts[0].local_file = '../other.json'; },
    v => { v.artifacts.push(v.artifacts[0]); },
  ]) {
    f.collect();
    f.change(receipt, edit);
    f.change('receipt.json', v => { v.artifacts.find(a => a.path === receipt).sha256 = sha(fs.readFileSync(f.local(receipt))); });
    assert.equal(result().standard, 'unverified');
  }
  f.collect();
  fs.chmodSync(f.local(name), 0o644);
  assert.deepEqual(result(), { standard: 'unverified', detailed: 'column_absent' });
  fs.chmodSync(f.local(name), 0o600);
  fs.unlinkSync(f.local(receipt));
  assert.deepEqual(result(), { standard: 'unverified', detailed: 'unverified' });
  f.collect();
  fs.unlinkSync(f.local(name));
  fs.symlinkSync(f.local('acquisition-app-downloads-detailed.json'), f.local(name));
  assert.deepEqual(result(), { standard: 'unverified', detailed: 'column_absent' });
  fs.unlinkSync(f.local(name));
  f.files[status].reports[0].rows++;
  f.collect();
  assert.deepEqual(result(), { standard: 'unverified', detailed: 'column_absent' });
  assert.equal(f.read().apple.purchases.state, 'source_checked');
});

test('one pinned ASC revision binds independent calendar, daily, catalog and capture evidence without disclosing amounts', t => {
  const f = fixture(t);
  const receipt = f.collect();
  const artifact = receipt.artifacts.find(a => a.path === latest);
  assert.equal(artifact.sha256, sha(JSON.stringify(f.files[latest])));
  assert.notEqual(artifact.sha256, artifact.local_sha256);
  assert.equal(artifact.local_sha256, sha(fs.readFileSync(f.local(latest))));
  assert.equal(f.requests.filter(p => p === archive).length, 1);
  const inputs = f.read(), apple = inputs.apple;
  assert.equal(apple.capture.state, 'stop_declarations_present');
  assert.equal(apple.catalog.state, 'no_title_candidate');
  assert.equal(apple.catalog.source_state, 'partial');
  assert.equal(apple.catalog.organic_terms, null);
  assert.equal(apple.daily.coverage.complete_days, 27);
  const [before, current] = apple.purchases.periods;
  assert.equal(before.state, 'not_observed');
  assert.equal(current.state, 'verified_monthly_estimate');
  assert.deepEqual([current.complete_daily_days, current.conflicting_days, current.provisional_days, current.missing_days], [28,1,1,1]);
  assert.equal(apple.purchases.latest_closed_month, true);
  assert.equal(f.read({ now: new Date('2026-05-01T00:00:00Z') }).apple.purchases.latest_closed_month, false);
  const lines = executionInputReport(inputs).join('\n');
  assert.match(lines, /28\/31/);
  assert.match(lines, /27\/28/);
  assert.doesNotMatch(JSON.stringify(inputs) + lines, /9\.41|12\.01|instance_id|SimpleMemo\/|00112233|Spotlight/);
  for (const key of ['gross_profit', 'cac', 'ltv', 'payback']) assert.equal(inputs[key], null);
});

test('only a matching daily mirror is admitted, while the calendar archive remains independent', t => {
  const f = fixture(t);
  f.collect();
  const mirror = mirrorFrom(f.files[series], null);
  mirror.synced_at = '2026-04-10';
  mirror.$comment = [];
  assert.equal(f.read({ mirror }).apple.daily.state, 'matched');
  mirror.covered_days++;
  assert.equal(f.read({ mirror }).apple.daily.state, 'mirror_mismatch');
  f.files[series].current.daily[first] = { state: 'observed', processing_date: processed };
  f.collect();
  assert.equal(f.read().apple.daily.state, 'unverified');
  assert.equal(f.read().apple.purchases.periods[1].state, 'verified_monthly_estimate');
});

test('a title or source change asks for inspection and cannot infer organic terms, consent or deployment', t => {
  const f = fixture(t);
  f.files[status].available_reports.push('App Search Terms');
  f.files[flags] = f.files[flags].replace('false', 'true');
  f.collect();
  const evidence = f.read().apple;
  assert.equal(evidence.catalog.state, 'review_columns');
  assert.equal(evidence.catalog.candidates, 1);
  assert.equal(evidence.catalog.organic_terms, null);
  assert.equal(evidence.capture.state, 'review_source');
  f.files[status].available_reports.push(' Page Views ');
  delete f.files[runtime];
  f.collect();
  assert.equal(f.read().apple.catalog.state, 'unverified');
  assert.equal(f.read().apple.capture.state, 'unverified');
  assert.equal(f.read().apple.daily.state, 'matched');
});

test('a stale, foreign, future or invalid receipt never reuses cached evidence', t => {
  const f = fixture(t);
  for (const change of [
    r => { r.status = 'stale'; }, r => { r.source = 'another'; }, r => { r.commit = 'main'; },
    r => { r.collected_at = '2026-04-09T16:00:01Z'; }, r => { r.collected_at = '2026-02-31T00:00:00Z'; }
  ]) {
    f.collect();
    f.change('receipt.json', change);
    const a = f.read().apple;
    for (const value of Object.values(a)) assert.equal(value.state, 'unverified');
  }
});

test('missing required files cannot leave an old successful receipt or a mix of new and old copies', t => {
  const f = fixture(t);
  f.collect();
  const original = fs.readFileSync(f.local(status));
  f.files[status].available_reports.push('New terms');
  delete f.files[retrieval];
  assert.throws(f.collect, /fixture missing/);
  assert.deepEqual(fs.readFileSync(f.local(status)), original);
  assert.equal(JSON.parse(fs.readFileSync(f.local('receipt.json'))).status, 'stale');
  assert.equal(f.read().apple.catalog.state, 'unverified');
});

test('bad bytes, a repeated or missing artifact, permissive files and redirected paths fail closed independently', t => {
  const f = fixture(t);
  f.collect();
  fs.appendFileSync(f.local(latest), ' ');
  assert.equal(f.read().apple.purchases.state, 'unverified');
  assert.equal(f.read().apple.catalog.state, 'no_title_candidate');
  for (const update of [
    r => { r.artifacts.push(r.artifacts[0]); }, r => { delete r.artifacts[0].local_sha256; },
    r => { r.artifacts[0].path = '../status.json'; }, r => { r.artifacts[0].observed_at = at.slice(0, 10); }
  ]) {
    f.collect();
    f.change('receipt.json', update);
    assert.equal(f.read().apple.catalog.state, 'unverified');
    assert.equal(f.read().apple.daily.state, 'matched');
  }
  f.collect();
  fs.chmodSync(f.local(status), 0o644);
  assert.equal(f.read().apple.catalog.state, 'unverified');
  fs.chmodSync(f.local(status), 0o600);
  fs.renameSync(f.local(status), f.local('saved'));
  fs.symlinkSync(f.local('saved'), f.local(status));
  assert.equal(f.read().apple.catalog.state, 'unverified');
  const dir = path.dirname(f.local(status));
  fs.renameSync(dir, dir + '-moved');
  fs.symlinkSync(dir + '-moved', dir, 'dir');
  assert.equal(f.read().apple.capture.state, 'unverified');
});

test('a changed source, a bad archive reference or an inconsistent day count cannot verify a month', t => {
  const f = fixture(t);
  const original = structuredClone(f.files);
  for (const change of [
    (p, record) => { record.days[first].metrics.purchases = 7; },
    (p, record) => { record.granularity = 'WEEKLY'; },
    (p, record) => { record.app_id = 'other'; },
    (p, record) => { record.instance_id = 'zz'; },
    p => { p.provenance.instance_id = '../unexpected'; }, p => { p.provenance.state = 'conflicting_instances'; },
    p => { p.provenance.processing_date = last; }, p => { p.to = '2026-04-01'; },
    p => { p.totals.proceeds_usd = '9.41'; }, p => { p.provenance.aggregates_sha256 = 'b'.repeat(64); },
    p => { p.daily_comparison.missing_dates = [last]; }, p => { p.daily_comparison.complete_observed_days++; },
    p => { p.daily_comparison.conflicting_dates = ['2026-03-32']; },
    p => { p.daily_comparison.state = 'complete'; }
  ]) {
    Object.assign(f.files, structuredClone(original));
    change(f.files[latest].granularities.MONTHLY.current, f.files[archive]);
    f.collect();
    const a = f.read().apple;
    assert.equal(a.purchases.periods[1].state, 'unverified', change.toString());
    assert.equal(a.purchases.periods[0].state, 'not_observed');
    assert.equal(a.daily.state, 'matched');
  }
  assert.ok(!f.requests.some(file => file.includes('..')));
});

test('an unverified retrieval cannot reuse last month or imply a zero', t => {
  const f = fixture(t);
  const original = structuredClone(f.files);
  for (const change of [
    () => { f.files[retrieval].granularities.MONTHLY.state = 'unavailable'; },
    () => { f.files[retrieval].fetched_at = '2026-04-09T00:00:00Z'; },
    () => { f.files[retrieval].granularities.MONTHLY.instance_count = 0; },
    () => { f.files[latest].timezone = 'JST'; }, () => { f.files[latest].app_id = 'other'; },
    () => { f.files[latest].generated_at = '2026-04-12T00:00:00Z'; }
  ]) {
    Object.assign(f.files, structuredClone(original));
    change();
    f.collect();
    const a = f.read().apple;
    assert.deepEqual(a.purchases, { state: 'unverified' });
    assert.equal(a.catalog.state, 'no_title_candidate');
  }
});

const attempt = { run_id: 'local-1', external_ref: '341', route: 'actions', attempted: true, outcome: 'failed', date_jst: '2026-04-01' };
const charge = { run_id: 341, date_jst: attempt.date_jst, total_cost_usd: 0.45821, route: 'actions', outcome: 'failed' };
const ledger = (runs, costs) => operatingCosts({ runs: { runs }, costs: { runs: costs }, now });

test('join only unique external run IDs and retain unmatched and analysis-only costs separately', () => {
  const runs = [attempt, { ...attempt, external_ref: null, run_id: '342' },
    { ...attempt, route: 'ccr', external_ref: null }, { ...attempt, attempted: false, external_ref: 345 },
    { ...attempt, external_ref: '346' }];
  const costs = [charge, { ...charge, run_id: '342' }, { ...charge, run_id: '343', task_kind: 'analysis', outcome: null },
    { ...charge, run_id: 345 }, { ...charge, run_id: '346', total_cost_usd: 0 }];
  const original = structuredClone({ runs, costs });
  const result = ledger(runs, costs);
  assert.deepEqual(result.months, [{ month_jst: '2026-04', attempted: 4, linked: 2, other_route: 1, no_github_id: 1,
    missing_charge: 0, conflicting_attempts: 0, charge_rows: 5, analysis_only: 1, unresolved_charges: 2,
    first_day_attempts: 4, first_day_charges: 5 }]);
  assert.deepEqual({ runs, costs }, original);
  assert.doesNotMatch(JSON.stringify(result), /local-1|0\.45821|total_cost_usd/);
  assert.deepEqual(ledger([...runs].reverse(), [...costs].reverse()), result);
  costs[0] = { ...charge, note: 'edited' };
  assert.deepEqual(ledger(runs, costs), result);
  costs[0].total_cost_usd = 1;
  assert.notEqual(ledger(runs, costs).evidence_sha256, result.evidence_sha256);
});

test('conflicting charges and multiple candidates are never credited, including across month boundaries', () => {
  for (const [r, c] of [
    [[attempt, attempt], [charge]], [[attempt], [charge, charge]],
    [[attempt], [{ ...charge, date_jst: '2026-03-31' }]], [[attempt], [{ ...charge, outcome: 'shipped' }]],
    [[attempt], [{ ...charge, route: 'other' }]], [[attempt], [{ ...charge, task_kind: 'analysis' }]],
    [[attempt], [{ ...charge, total_cost_usd: -1 }]], [[attempt], [{ ...charge, total_cost_usd: '0' }]],
    [[attempt], [{ ...charge, total_cost_usd: Infinity }]], [[attempt], [{ ...charge, run_id: null }]],
    [[{ ...attempt, external_ref: null }], [{ ...charge, run_id: null }]],
    [[{ ...attempt, external_ref: '0341' }], [charge]], [[attempt], [{ ...charge, date_jst: '2026-02-30' }]],
    [[{ ...attempt, external_ref: 2 ** 60 }], [{ ...charge, run_id: 2 ** 60 }]],
  ]) {
    const result = ledger(r, c);
    assert.ok(result.months.length > 0 && result.months.every(m => m.linked === 0));
    for (const m of result.months) {
      assert.equal(m.attempted, m.other_route + m.no_github_id + m.missing_charge + m.conflicting_attempts);
      assert.equal(m.charge_rows, m.unresolved_charges + m.analysis_only);
    }
  }
  assert.equal(ledger([attempt], []).months[0].missing_charge, 1);
  assert.equal(ledger([null], [{ ...charge, date_jst: '2026-04-11' }]).invalid_charges, 1);
  assert.equal(ledger([null], []).invalid_runs, 1);
  assert.equal(ledger([], null).state, 'ledger_unavailable');
});

test('review fingerprint ignores refresh-only changes but follows source corrections and policy signals', t => {
  const f = fixture(t);
  f.collect();
  const r = f.read(), original = executionInputMaterial(r);
  const refreshed = structuredClone(r);
  refreshed.apple.commit = 'c'.repeat(40);
  refreshed.apple.collected_at = '2026-04-10T00:00:00Z';
  for (const key of ['daily', 'catalog', 'purchases']) refreshed.apple[key].as_of = '2026-04-09T00:00:00Z';
  assert.deepEqual(executionInputMaterial(refreshed), original);
  assert.notEqual(r.apple.commit, refreshed.apple.commit);
  f.files[status].available_reports.reverse();
  f.collect();
  assert.deepEqual(executionInputMaterial(f.read()), original);
  for (const change of [
    a => { a.purchases.periods[1].source_digest = '0'.repeat(64); },
    a => { a.daily.coverage.complete_days--; }, a => { a.catalog.state = 'review_columns'; },
    a => { a.capture.state = 'review_source'; }
  ]) {
    const other = structuredClone(r);
    change(other.apple);
    assert.notDeepEqual(executionInputMaterial(other), original);
  }
  assert.equal(executionInputMaterial(null), null);
});

test('a completed weekly fetch without crashes is not a comparison, and the original fetch time controls freshness', t => {
  const f = fixture(t);
  const manifest = 'data/asc-release-health/retrieval.json';
  const sessions = 'data/asc-release-health/app-sessions-standard.json';
  const crashes = 'data/asc-release-health/app-crashes.json';
  const report = (name, metric) => ({ schema: 'asc_release_health_weekly_v1', app_id: purchase.app_id,
    state: 'ok', devices: ['iPhone','iPad'], granularity: 'WEEKLY', processing_date: processed,
    report: name, metric, fetched_at: at });
  const entry = { requested: true, catalog_present: true, weekly_started: true, weekly_completed: true, state: 'ok' };
  f.files[manifest] = { schema: 'asc_release_health_retrieval_v1', app_id: purchase.app_id, granularity: 'WEEKLY',
    started_at: '2026-04-07T23:59:55Z', finished_at: at, error_stage: null, reports: {
      'App Sessions Standard': entry, 'App Crashes': { ...entry, state: 'not_received' }
    } };
  f.files[sessions] = report('App Sessions Standard', 'Sessions');
  f.files[crashes] = { state: 'not_received', report: 'App Crashes', fetched_at: at };
  f.collect();
  const read = () => f.read().apple.release_health;
  assert.deepEqual(read(), { state: 'report_gap', sessions: 'ok', crashes: 'not_received', as_of: at,
    older_than_24h: true, comparable_crash_rate: null });
  f.files[crashes] = report('App Crashes', 'Crashes');
  f.collect();
  assert.equal(read().state, 'unverified');
  f.files[manifest].reports['App Crashes'].state = 'ok';
  f.collect();
  assert.equal(read().state, 'check_ios_gate');
  assert.equal(read().comparable_crash_rate, null);
  for (const mutate of [
    () => { f.files[crashes].report = 'App Crashes Expanded'; },
    () => { f.files[sessions].granularity = 'DAILY'; },
    () => { f.files[manifest].reports['App Crashes'].weekly_completed = false; },
    () => { f.files[manifest].started_at = '2026-04-08T00:00:01Z'; },
    () => { f.files[manifest].app_id = 'other'; },
    () => { f.files[sessions].fetched_at = '2026-04-06T00:00:00Z'; }
  ]) {
    const backup = structuredClone(f.files);
    mutate();
    f.collect();
    assert.equal(read().state, 'unverified');
    assert.equal(f.read().apple.daily.state, 'matched');
    Object.assign(f.files, backup);
  }
});

test('before and after or missing control declarations do not establish incrementality', t => {
  const f = fixture(t);
  const experiments = ['none', 'pre_post', undefined].map((kind, i) => ({
    id: 'e-' + i, legacy_status: 'evaluated', ownership_record: { control: { kind } }
  }));
  const original = f.read({ experiments });
  assert.equal(original.controls.state, 'no_registered_holdout');
  assert.deepEqual(original.controls.declarations, { holdout: 0, pre_post: 1, none: 1, unknown: 1 });
  experiments.push({ id: 'candidate', legacy_status: 'running', ownership_record: {control: {kind: 'holdout'}} });
  const next = f.read({ experiments });
  assert.equal(next.controls.state, 'inspect_assignment_and_outcomes');
  assert.deepEqual(next.controls.registered, [{ id: 'candidate', status: 'running' }]);
  assert.equal(next.controls.incremental_effect, null);
  assert.notDeepEqual(executionInputMaterial(original), executionInputMaterial(next));
  assert.equal(f.read().controls.state, 'unverified');
});
