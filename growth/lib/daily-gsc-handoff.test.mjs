import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {buildMeta, emptyBuckets, writeSnapshot, mergeByKey} from './snapshot.mjs';
import {packDaily, snapshotFromDaily, retainedDaily, dailyHash, DAILY_REPO, DAILY_WORKFLOW, dailyJobsEndpoint} from './daily-gsc-handoff.mjs';
import {seal, unseal} from './analytics-envelope.mjs';
import {collectDailyGsc} from './company-daily-gsc.mjs';
import {companySearch} from './company-search.mjs';
import {analyzeSnapshot} from './analysis.mjs';
import {collectData} from './company-data.mjs';
import {opportunities} from './company-loop.mjs';
import {registerGrowthFollowup, evaluateGrowthFollowup, inspectGrowthFollowups} from './company-growth-followup.mjs';
import {gscBaseline, gscScope} from './experiment-evidence.mjs';

const now = new Date('2026-09-14T00:00:00Z'), label = '2026-09-13';
const keys = crypto.generateKeyPairSync('rsa', {modulusLength: 3072,
  publicKeyEncoding: {type: 'spki', format: 'pem'}, privateKeyEncoding: {type: 'pkcs8', format: 'pem'}});
const remote = {id: 123, run_attempt: 1, repository: {full_name: DAILY_REPO}, path: DAILY_WORKFLOW,
  head_sha: 'a'.repeat(40), head_branch: 'main', event: 'schedule', status: 'completed', conclusion: 'success',
  run_started_at: '2026-09-13T21:00:00Z', updated_at: '2026-09-13T21:10:00Z'};
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-gsc-')); fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const buckets = emptyBuckets();
  buckets.dates = Array.from({length: 28}, (_, i) => ({date: new Date(Date.parse('2026-08-14') + i * 86400000).toISOString().slice(0, 10), clicks: 4, impressions: 100, ctr: .04, position: 5}));
  buckets.pages = [{page: '/example/', clicks: 112, impressions: 2800, ctr: .04, position: 5}];
  buckets.queries = [{query: 'sample', clicks: 56, impressions: 1400, ctr: .04, position: 5}];
  buckets['query-pages'] = [{...buckets.queries[0], page: '/example/'}];
  buckets.devices = [{device: 'MOBILE', clicks: 112, impressions: 2800, ctr: .04, position: 5}];
  buckets.countries = [{country: 'jpn', clicks: 112, impressions: 2800, ctr: .04, position: 5}];
  const meta = buildMeta({label, buckets, source: 'bigquery', period: '2026-08-14..2026-09-10',
    extra: {bigquery: {project: 'yurika-simplememo', dataset: 'searchconsole', site_url: 'sc-domain:simplememofast.com', search_type: 'WEB', window_days_requested: 28, window_days_available: 28}}});
  const dir = path.join(root, 'source'); writeSnapshot({label, buckets, meta, dir});
  const env = {GITHUB_REPOSITORY: DAILY_REPO, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule',
    GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: remote.head_sha};
  const payload = packDaily({directory: dir, label, env, now: new Date('2026-09-13T21:05:00Z')});
  return {root, dir, env, payload};
}

test('same collector bytes survive encryption; canonical totals, curves, query/page joins and detector output retain parity', t => {
  const {dir, payload} = fixture(t), recovered = unseal(seal(payload, keys.publicKey), keys.privateKey);
  assert.deepEqual(recovered, payload);
  for (const [file, entry] of Object.entries(payload.files)) assert.equal(entry.body, fs.readFileSync(path.join(dir, label, file), 'utf8'));
  const before = snapshotFromDaily(payload, {now, remote}), after = snapshotFromDaily(recovered, {now, remote});
  assert.deepEqual(analyzeSnapshot(before), analyzeSnapshot(after));
  assert.equal(after.queryPages.length, 1); assert.equal(after.meta.totals.clicks, 112);
  assert.equal(after.meta.aio, null); assert.deepEqual(after.pagesAio, []);
});

test('pooled canonical pages pass unchanged handoff validation; unmerged duplicates still fail', t => {
  const {dir,env,payload}=fixture(t), buckets=emptyBuckets();
  for(const kind of Object.keys(buckets))buckets[kind]=payload.files[kind+'.json']?JSON.parse(payload.files[kind+'.json'].body):[];
  const original=JSON.parse(payload.files['meta.json'].body);
  buckets.pages=[{page:'/example/',clicks:56,impressions:1400,ctr:.04,position:4},
    {page:'/example/',clicks:56,impressions:1400,ctr:.04,position:6}];
  const meta=()=>buildMeta({label,buckets,source:original.source,period:original.period_start+'..'+original.period_end,
    extra:{bigquery:original.bigquery}});
  writeSnapshot({label,buckets,meta:meta(),dir});
  assert.throws(()=>packDaily({directory:dir,label,env,now}),/duplicate dimension row/);
  buckets.pages=mergeByKey(buckets.pages,['page'],{positionDigits:null,rejectMissingKey:true});
  writeSnapshot({label,buckets,meta:meta(),dir});
  const packed=packDaily({directory:dir,label,env,now}), recovered=unseal(seal(packed,keys.publicKey),keys.privateKey);
  const snapshot=snapshotFromDaily(recovered,{now});
  assert.deepEqual(snapshot.meta.totals,original.totals);
  assert.equal(snapshot.pages.length,1);assert.equal(snapshot.pages[0].position,5);
  assert.deepEqual(analyzeSnapshot(snapshot),analyzeSnapshot(snapshotFromDaily(payload,{now})));
});

test('wrong workflow, branch, attempt, source, run outcome and timing cannot authenticate an artifact', t => {
  const {payload} = fixture(t);
  for (const change of [{path: 'other.yml'}, {head_branch: 'Codex/unreviewed'}, {head_sha: 'b'.repeat(40)}, {run_attempt: 2},
    {conclusion: 'failure'}, {status: 'in_progress'}, {event: 'pull_request'}, {repository: {full_name: 'other/repo'}},
    {run_started_at: '2026-09-14T00:00:00Z'}, {updated_at: '2026-09-13T21:01:00Z'}])
    assert.throws(() => snapshotFromDaily(payload, {now, remote: {...remote, ...change}}));
});

test('tampering, missing days, unknown files, totals drift and stale snapshots are rejected without inventing zeroes', t => {
  const {payload, dir, env} = fixture(t);
  const bad = structuredClone(payload); bad.files['dates.json'].body += ' '; assert.throws(() => snapshotFromDaily(bad, {now, remote}));
  for (const file of ['queries.json', 'pages.json', 'dates.json', 'query-pages.json', 'devices.json', 'countries.json']) {
    const incomplete = structuredClone(payload); delete incomplete.files[file];
    assert.throws(() => snapshotFromDaily(incomplete, {now, remote}));
  }
  for (const [name, mutation] of [
    ['dates.json', rows => rows.slice(1)], ['pages.json', rows => [...rows, rows[0]]],
    ['meta.json', meta => ({...meta, totals: {...meta.totals, clicks: 999}})],
    ['query-pages.json', rows => [{...rows[0], page: '//other.example/'}]],
  ]) {
    const value = structuredClone(payload), body = JSON.stringify(mutation(JSON.parse(value.files[name].body)));
    value.files[name] = {body, sha256: dailyHash(body)};
    assert.throws(() => snapshotFromDaily(value, {now, remote}));
  }
  assert.throws(() => snapshotFromDaily({...payload, files: {...payload.files, '.env': {body: '{}', sha256: dailyHash('{}')}}}, {now, remote}));
  assert.throws(() => snapshotFromDaily(payload, {now: new Date('2026-09-20'), remote}));
  assert.throws(() => packDaily({directory: dir, label, env: {...env, GITHUB_REF: 'refs/heads/unreviewed'}, now}));
  fs.writeFileSync(path.join(dir, label, 'unrelated-secret.txt'), 'must not be bundled');
  assert(!JSON.stringify(packDaily({directory: dir, label, env, now})).includes('must not be bundled'));
});

function readerFixture(t) {
  const {root, payload} = fixture(t), privateKeyFile = path.join(root, 'key.pem');
  fs.writeFileSync(privateKeyFile, keys.privateKey, {mode: 0o600});
  const envelope = seal(payload, keys.publicKey), calls = [];
  const run = (name, args) => {
    calls.push(args); assert.equal(name, 'gh');
    if (args[0] === 'run' && args[1] === 'download') {
      fs.writeFileSync(path.join(args[args.indexOf('--dir') + 1], 'seo-daily.enc.json'), JSON.stringify(envelope)); return '';
    }
    assert.equal(args[0], 'api'); assert(!args.includes('--method'));
    return JSON.stringify(args[1].endsWith('/artifacts')
      ? {artifacts: [{id: 789, name: 'seo-daily-encrypted-123-1', expired: false, size_in_bytes: 10000}]}
      : {workflow_runs: [remote]});
  };
  const opts = {stateRoot: root, now, run, privateKeyFile};
  return {root, payload, opts, calls};
}

test('existing reader admits one exact remote artifact, caches by run/attempt, feeds the same Company detectors and only calls read APIs', t => {
  const {root, opts, calls, payload} = readerFixture(t);
  const receipt = collectDailyGsc(opts); assert.equal(receipt.status, 'verified'); assert.equal(receipt.new_queries, 0);
  assert.equal(fs.statSync(receipt.output).mode & 0o777, 0o600);
  const reused = collectDailyGsc(opts); assert.equal(reused.reused, true);
  assert.equal(calls.filter(a => a[0] === 'run').length, 1);
  const selected = companySearch({stateRoot: root, now, fallback: null, history: []});
  assert.equal(selected.evidence.selected, 'verified_seo_daily_handoff'); assert.equal(selected.evidence.query_pages, 'observed');
  assert.deepEqual(selected.analysis, analyzeSnapshot(retainedDaily({stateRoot: root, now}).snapshot));
  const latest = path.join(root, 'data/seo-daily/latest.json');
  for (const change of [{remote: null}, {remote: undefined}, {source_commit: 'b'.repeat(40)}, {run_id: 456}, {window: {start: '2026-08-13', end: '2026-09-09'}}]) {
    fs.writeFileSync(latest, JSON.stringify({...receipt, ...change}));
    assert.throws(() => retainedDaily({stateRoot: root, now}));
  }
  fs.writeFileSync(latest, JSON.stringify(receipt));
  fs.appendFileSync(receipt.output, ' '); assert.throws(() => retainedDaily({stateRoot: root, now}));
  const invalid = companySearch({stateRoot: root, now, fallback: null, history: []});
  assert.equal(invalid.snapshot, null); assert.equal(invalid.failures[0].reason, 'daily_handoff_not_admitted');
});

test('no remote artifact remains unavailable; it does not dispatch a duplicate query or stop independent sources', async t => {
  const {root} = fixture(t); let independent = false;
  const run = (name, args) => {assert.equal(name, 'gh'); assert.equal(args[0], 'api'); return JSON.stringify(args[1].endsWith('/artifacts') ? {artifacts: []} : {workflow_runs: [remote]});};
  const receipt = await collectData({stateRoot: root, now, makeConnections: () => ({}), operations: [
    ['gsc_daily_handoff', () => collectDailyGsc({stateRoot: root, now, run})],
    ['independent', () => {independent = true; return {status: 'verified'};}],
  ]});
  assert.equal(receipt.status, 'partial'); assert.equal(independent, true);
  assert.equal(receipt.receipts[0].receipt.failures[0].reason, 'encrypted_artifact_not_available');
  assert(!fs.existsSync(path.join(root, 'data/seo-daily/latest.json')));
});

function independentProof() {
  const failed = {...remote, conclusion: 'failure'};
  const job = {id: 456, run_id: remote.id, run_attempt: remote.run_attempt, head_sha: remote.head_sha,
    name: 'measure', status: 'completed', conclusion: 'success',
    started_at: '2026-09-13T21:01:00Z', completed_at: '2026-09-13T21:09:00Z',
    steps: ['Export preflight', "Ingest today's window (not committed)", 'Detectors',
      'Encrypt existing daily snapshot for Company', 'Retain encrypted daily snapshot']
      .map(name => ({name, status: 'completed', conclusion: 'success'}))};
  return {failed, proof: {schema_version: 1, endpoint: dailyJobsEndpoint(failed), run_id: remote.id,
    run_attempt: remote.run_attempt, source_sha: remote.head_sha, observed_at: now.toISOString(),
    inventory: {total_count: 2, jobs: [job, {...job, id: 457, name: 'Bing search read-only', conclusion: 'failure', steps: []}]}}};
}

test('failed sibling with successful exact-attempt GSC retains encrypted parity through collection, cache and Company search', t => {
  const {root, payload} = fixture(t), {failed, proof} = independentProof();
  const privateKeyFile = path.join(root, 'key.pem'); fs.writeFileSync(privateKeyFile, keys.privateKey, {mode: 0o600});
  const envelope = seal(payload, keys.publicKey), calls = [];
  const run = (name, args) => {
    calls.push(args); assert.equal(name, 'gh');
    if (args[0] === 'run' && args[1] === 'download') {
      fs.writeFileSync(path.join(args[args.indexOf('--dir') + 1], 'seo-daily.enc.json'), JSON.stringify(envelope)); return '';
    }
    assert.equal(args[0], 'api'); assert(!args.includes('--method'));
    if (args[1].includes('/jobs?')) {assert.equal(args[1], proof.endpoint); return JSON.stringify(proof.inventory);}
    if (args[1].endsWith('/artifacts')) return JSON.stringify({artifacts: [{id: 789, name: 'seo-daily-encrypted-123-1', expired: false, size_in_bytes: 10000}]});
    assert(args[1].includes('status=completed&per_page=3')); return JSON.stringify({workflow_runs: [failed]});
  };
  const opts = {stateRoot: root, now, run, privateKeyFile}, receipt = collectDailyGsc(opts);
  assert.equal(receipt.status, 'verified'); assert.equal(receipt.remote.conclusion, 'failure');
  assert.deepEqual(receipt.gsc_job_proof, proof); assert.equal(receipt.new_queries, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(receipt.output)), payload);
  const reused = collectDailyGsc(opts); assert.equal(reused.reused, true);
  assert.equal(calls.filter(a => a[0] === 'run').length, 1);
  assert.equal(calls.filter(a => a[1].includes('/jobs?')).length, 2, 'cache still requires current exact-attempt evidence');
  const expected = analyzeSnapshot(snapshotFromDaily(payload, {now, remote}));
  assert.deepEqual(companySearch({stateRoot: root, now, fallback: null, history: []}).analysis, expected);
  const health = JSON.parse(fs.readFileSync(path.join(root, 'data/seo-daily/health.json')));
  assert.equal(health.status, 'verified'); assert.equal(health.workflow_conclusion, 'failure'); assert.equal(health.gsc_job_id, 456);
  const latest = path.join(root, 'data/seo-daily/latest.json');
  for (const badProof of [null, {...proof, run_attempt: 2}, {...proof, source_sha: 'b'.repeat(40)}]) {
    fs.writeFileSync(latest, JSON.stringify({...reused, gsc_job_proof: badProof}));
    assert.throws(() => retainedDaily({stateRoot: root, now}));
  }
  fs.writeFileSync(latest, JSON.stringify(reused));
  assert.throws(() => retainedDaily({stateRoot: root, now: new Date('2026-09-20')}));
});

test('partial-workflow admission rejects incomplete, wrong-attempt, skipped-step and failed-GSC proof', t => {
  const {payload} = fixture(t), {failed, proof} = independentProof();
  const verify = p => snapshotFromDaily(payload, {now, remote: failed, gscJobProof: p});
  assert.doesNotThrow(() => verify(proof));
  for (const mutate of [
    p => {p.endpoint = p.endpoint.replace('/attempts/1/', '/attempts/2/');},
    p => {p.run_attempt = 2;}, p => {p.run_id = 124;}, p => {p.source_sha = 'b'.repeat(40);},
    p => {p.observed_at = '2026-09-13T21:09:00Z';}, p => {p.observed_at = '2026-09-15T00:00:00Z';},
    p => {p.inventory.total_count = 3;}, p => {p.inventory.jobs[0].name = 'other';},
    p => {p.inventory.jobs[1] = {...p.inventory.jobs[0], id: 458};},
    p => {p.inventory.jobs[1].id = p.inventory.jobs[0].id;},
    p => {p.inventory.jobs[0].run_id = 124;}, p => {p.inventory.jobs[0].run_attempt = 2;},
    p => {p.inventory.jobs[0].head_sha = 'b'.repeat(40);}, p => {p.inventory.jobs[0].status = 'in_progress';},
    p => {p.inventory.jobs[0].conclusion = 'failure';}, p => {p.inventory.jobs[1].conclusion = 'success';},
    p => {p.inventory.jobs[0].completed_at = '2026-09-13T21:04:00Z';},
    p => {p.inventory.jobs[0].started_at = '2026-09-13T20:59:00Z';},
    p => {p.inventory.jobs[0].completed_at = '2026-09-13T21:11:00Z';},
    p => {p.inventory.jobs[0].steps.pop();},
    p => {p.inventory.jobs[0].steps.push(p.inventory.jobs[0].steps[0]);},
    p => {p.inventory.jobs[0].steps[3].conclusion = 'skipped';},
    p => {p.inventory.jobs[0].steps[4].conclusion = 'failure';},
    p => {p.inventory.jobs[0].steps[1].status = 'in_progress';},
    p => {p.inventory.jobs = Array.from({length: 100}, (_, i) => ({...p.inventory.jobs[0], id: i + 1})); p.inventory.total_count = 100;},
  ]) {const changed = structuredClone(proof); mutate(changed); assert.throws(() => verify(changed));}
  for (const change of [{conclusion: 'cancelled'}, {status: 'in_progress'}, {head_sha: 'b'.repeat(40)}, {run_attempt: 2}])
    assert.throws(() => snapshotFromDaily(payload, {now, remote: {...failed, ...change}, gscJobProof: proof}));
});

test('failed GSC cannot download or admit an artifact even if its sibling succeeded', t => {
  const {root} = fixture(t), {failed, proof} = independentProof();
  proof.inventory.jobs[0].conclusion = 'failure'; proof.inventory.jobs[1].conclusion = 'success';
  const run = (name, args) => {
    assert.equal(name, 'gh'); assert.equal(args[0], 'api');
    assert(!args[1].endsWith('/artifacts'), 'failed GSC must be rejected before artifact lookup');
    return JSON.stringify(args[1].includes('/jobs?') ? proof.inventory : {workflow_runs: [failed]});
  };
  const result = collectDailyGsc({stateRoot: root, now, run});
  assert.equal(result.status, 'unavailable'); assert.equal(result.failures.length, 1);
  assert(!fs.existsSync(path.join(root, 'data/seo-daily/latest.json')));
});

function followupFixture(t) {
  const {root, opts, calls} = readerFixture(t);
  const receipt = collectDailyGsc(opts);
  const received = calls.length;
  const checkAt = new Date('2026-12-26T00:00:00Z');
  const index = () => inspectGrowthFollowups({stateRoot:root, now:checkAt}).daily_inputs;
  const register = (id, query, threshold=10, overrides={}) => {
    const parent = {id, status:'evaluated', decision:'inconclusive', evaluated_at:'2026-08-10',
      page:'/example/', type:'title_test', started_at:'2026-08-01', target_metric:'ctr',
      baseline:{clicks:20, impressions:100, ctr:0.2, position:5, window:'2026-07-01..2026-07-28'},
      min_sample:{metric:'clicks',threshold}};
    if (query) parent.measurement_scope = {kind:'query_page', page:parent.page, query};
    parent.evidence = {kind:'gsc_comparison', source:'gsc', target_metric:'ctr',
      baseline:gscBaseline(parent), scope:gscScope(parent)};
    return registerGrowthFollowup({stateRoot:root, experimentId:id, experiments:[parent],
      evaluationDate:'2026-09-14', postStart:'2026-08-14', postEnd:'2026-09-10',
      rationale:'Preserve exact window and original target', now:new Date('2026-08-12'), ...overrides}).id;
  };
  const evaluate = (id, overrides={}) => evaluateGrowthFollowup({stateRoot:root, id, dailyRun:'123-1',
    decision:'keep', rationale:'Reviewed the original scope and competing edits', now:checkAt, ...overrides});
  const ledger = () => fs.readFileSync(path.join(root, 'growth-followups.json'),'utf8');
  t.after(() => assert.equal(calls.length, received, 'follow-up must not dispatch or retrieve another report'));
  return {root, receipt, checkAt, index, register, evaluate, ledger};
}

function queue(followups) {
  return opportunities({automation:{failures:[]}, growth:{followups, experiments:[],
    cta_measurement:{status:'quality_blocked'}}});
}

test('only verified windows and scopes can displace other work in the automatic review queue', t => {
  const {root,checkAt,register,ledger,evaluate} = followupFixture(t);
  const page = register('page'), small = register('small','sample',80), wrong = register('wrong','not here');
  const adjacent = register('adjacent',null,10,{postStart:'2026-08-15',postEnd:'2026-09-11'});
  const before = ledger();
  const read = () => inspectGrowthFollowups({stateRoot:root, now:checkAt});
  const ranked = queue(read());
  const candidate = id => ranked.find(c => c.id === 'followup:' + id);
  for (const id of [page, small]) {
    assert(candidate(id).priority > 0);
    assert.equal(candidate(id).daily_runs[0].run, '123-1');
  }
  assert.equal(candidate(small).daily_runs[0].sample_sufficient, false);
  for (const id of [wrong, adjacent]) {
    assert.equal(candidate(id).executable, false);
    assert.equal(candidate(id).priority, null);
    assert.equal(candidate(id).input_state, 'awaiting_matching_snapshot');
  }
  assert.equal(ledger(), before);
  evaluate(page);
  evaluate(small,{decision:'inconclusive'});
  const remaining = queue(read());
  assert.equal(remaining[0].id,'diagnose:cta-measurement');
  assert.equal(remaining.length,3);
  assert(remaining.slice(1).every(c => c.priority === null));
});

test('unverified or ambiguous indexes stay pending and a new inspection can restore eligibility', t => {
  const {root,checkAt,register,ledger} = followupFixture(t);
  register('page');
  const before = ledger();
  const read = () => inspectGrowthFollowups({stateRoot:root, now:checkAt});
  const doc = read(), [check] = doc.daily_inputs.checks;
  for (const checks of [undefined, [], [check,check], [{...check,window:'different'}],
    [{...check,id:'other'}], [{...check,candidates:[{}]}]]) {
    const rows = queue({...doc,daily_inputs:{checks}});
    assert.equal(rows[0].kind, 'diagnose_measurement');
    assert.equal(rows[1].priority, null);
    assert.equal(rows[1].input_state, 'unverified_index');
  }
  const file = path.join(root,'data/seo-daily/123-1/snapshot.json');
  const original = fs.readFileSync(file);
  fs.appendFileSync(file,' ');
  assert.equal(queue(read())[0].kind, 'diagnose_measurement');
  fs.writeFileSync(file,original);
  assert.equal(queue(read())[0].kind, 'evaluate_growth_followup');
  assert.equal(ledger(), before);
});

test('one captured daily snapshot can supply mature follow-ups without turning it into current search data', t => {
  const {root,receipt,checkAt,index,register,evaluate,ledger} = followupFixture(t);
  const a = register('page'), b = register('exact','sample',80), c = register('wrong','not here');
  const d = register('adjacent',null,10,{postStart:'2026-08-15',postEnd:'2026-09-11'});
  const before = ledger();
  assert.throws(() => retainedDaily({stateRoot:root,now:checkAt}));
  const {checks,...summary} = index();
  assert.deepEqual(summary,{due:4,windows:2,checked:1,unavailable:0,matched_reviews:2});
  assert.deepEqual(checks.map(r=>r.candidates.map(v=>v.sample_sufficient)),[[true],[false],[],[]]);
  assert.equal(checks[0].candidates[0].snapshot_sha256,receipt.sha256);
  assert.equal(checks[2].unmatched_runs,1);
  assert.equal(checks[3].unmatched_runs,0);
  assert.equal(inspectGrowthFollowups({stateRoot:root, now:new Date('2026-09-12')}).daily_inputs.checked,0);
  assert.throws(()=>evaluate(a,{now:new Date('2026-09-12')}),/due/);
  assert.throws(()=>evaluate(a,{snapshotDirectory:root}),/Choose one/);
  assert.throws(()=>evaluate(b),/sample/);
  assert.throws(()=>evaluate(c,{decision:'inconclusive'}),/matching measurement row/);
  assert.throws(()=>evaluate(d),/window/);
  assert.equal(ledger(),before);
  const page = evaluate(a);
  assert.equal(page.evidence.post.clicks,112);
  assert.equal(page.evidence.artifacts[1].sha256,receipt.sha256);
  assert.equal(page.evidence.artifacts[0].name,'123-1/receipt.json');
  const exact = evaluate(b,{decision:'inconclusive'});
  assert.equal(exact.evidence.post.clicks,56);
  assert.equal(exact.parent.decision,'inconclusive');
  assert.throws(()=>evaluate(a),/due/);
  assert.equal(index().due,2);
  assert(!Object.hasOwn(JSON.parse(ledger()),'daily_inputs'));
});

test('historical GSC maturity uses the Pacific date at observation, including midnight in daylight time', t => {
  const {receipt,index,register,evaluate,ledger} = followupFixture(t);
  const id = register('page'), before = ledger();
  const file = path.join(path.dirname(receipt.output), 'receipt.json');
  const payload = JSON.parse(fs.readFileSync(receipt.output));
  function observeAt(time) {
    payload.observed_at = '2026-09-13T' + time + 'Z';
    const bytes = JSON.stringify(payload);
    fs.writeFileSync(receipt.output, bytes);
    const run = {...receipt.remote, run_started_at:'2026-09-13T06:58:00Z', updated_at:'2026-09-13T07:05:00Z'};
    fs.writeFileSync(file, JSON.stringify({...receipt, remote:run, sha256:dailyHash(bytes)}));
  }
  observeAt('06:59:59');
  assert.throws(() => evaluate(id), /calendar days of lag/);
  assert.equal(index().matched_reviews, 0);
  assert.equal(ledger(), before);
  observeAt('07:00:00');
  assert.equal(index().matched_reviews, 1);
  assert.equal(evaluate(id).status, 'EVALUATED');
});

test('retained daily review fails closed on mismatched provenance, clock, private files and changed input', t => {
  const {receipt,index,register,evaluate,ledger} = followupFixture(t);
  const id = register('page'), before = ledger();
  const file = path.join(path.dirname(receipt.output),'receipt.json');
  const original = fs.readFileSync(file);
  const reject = () => {
    assert.throws(()=>evaluate(id));
    assert.equal(index().matched_reviews,0);
    assert.equal(ledger(),before);
  };
  for(const dailyRun of ['../123-1','123-2','123','123-1/','00-1','/tmp']) assert.throws(()=>evaluate(id,{dailyRun}));
  for(const change of [r=>r.remote.head_branch='other',r=>r.source_commit='d'.repeat(40),
      r=>r.collected_at='2026-09-13T21:06:00Z',r=>r.collected_at='2030-01-01T00:00:00Z',
      r=>r.collected_at='2026-09-21T00:00:00Z',r=>r.sha256='0'.repeat(64),
      r=>r.output=path.join(path.dirname(r.output),'other'),r=>r.remote.run_attempt++,
      r=>r.remote.conclusion='failure',r=>r.new_queries++,r=>r.window.end='2026-09-11']){
    const bad=JSON.parse(original); change(bad); fs.writeFileSync(file,JSON.stringify(bad)); reject();
  }
  fs.writeFileSync(file,original);
  fs.chmodSync(receipt.output,0o644);reject();fs.chmodSync(receipt.output,0o600);
  fs.renameSync(file,file+'.save');fs.symlinkSync(file+'.save',file);reject();
  fs.unlinkSync(file);fs.renameSync(file+'.save',file);
  assert.equal(index().matched_reviews,1);
  fs.appendFileSync(receipt.output,' ');reject();
});
