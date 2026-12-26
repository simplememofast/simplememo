// Preserve the existing SEO Daily output, without querying or refitting it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {BUCKET_KINDS, buildMeta} from './snapshot.mjs';
import {inspectSnapshot} from '../../scripts/autopilot-data.mjs';

export const DAILY_WORKFLOW = '.github/workflows/seo-daily.yml';
export const DAILY_REPO = 'simplememofast/simplememo';
export const DAILY_LIMIT = 16 * 1024 ** 2;
export const dailyHash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const FILES = ['meta.json', ...BUCKET_KINDS.map(k => k + '.json')];
const dateOK = s => /^\d{4}-\d{2}-\d{2}$/.test(s ?? '') && new Date(s).toISOString().slice(0, 10) === s;

export const dailyJobsEndpoint = remote => `repos/${DAILY_REPO}/actions/runs/${remote.id}/attempts/${remote.run_attempt}/jobs?per_page=100`;
const GSC_STEPS = ['Export preflight', "Ingest today's window (not committed)", 'Detectors',
  'Encrypt existing daily snapshot for Company', 'Retain encrypted daily snapshot'];

// A failed sibling must not invalidate GSC, but the whole workflow stays failed.
export function verifyDailyJobProof(proof, {remote, now = new Date()}) {
  assert.equal(remote.status, 'completed'); assert.equal(remote.conclusion, 'failure');
  assert.equal(proof?.schema_version, 1); assert.equal(proof.endpoint, dailyJobsEndpoint(remote));
  assert.equal(proof.run_id, remote.id); assert.equal(proof.run_attempt, remote.run_attempt);
  assert.equal(proof.source_sha, remote.head_sha);
  assert(Date.parse(proof.observed_at) >= Date.parse(remote.updated_at) && Date.parse(proof.observed_at) <= now.getTime());
  const inventory = proof.inventory, jobs = inventory?.jobs;
  assert(Array.isArray(jobs) && jobs.length > 0 && jobs.length < 100);
  assert.equal(inventory.total_count, jobs.length, 'complete bounded job inventory required');
  assert.equal(new Set(jobs.map(j => j.id)).size, jobs.length);
  for (const job of jobs) {
    assert(Number.isSafeInteger(job.id) && job.id > 0);
    assert.equal(job.run_id, remote.id); assert.equal(job.run_attempt, remote.run_attempt);
    assert.equal(job.head_sha, remote.head_sha); assert.equal(job.status, 'completed');
  }
  const matches = jobs.filter(j => j.name === 'measure'); assert.equal(matches.length, 1);
  const job = matches[0]; assert.equal(job.conclusion, 'success');
  assert(jobs.some(j => j.id !== job.id && j.conclusion === 'failure'), 'failed sibling must remain explicit');
  assert(Date.parse(job.started_at) >= Date.parse(remote.run_started_at)
    && Date.parse(job.completed_at) >= Date.parse(job.started_at)
    && Date.parse(job.completed_at) <= Date.parse(remote.updated_at));
  assert(Array.isArray(job.steps));
  for (const name of GSC_STEPS) {
    const steps = job.steps.filter(s => s.name === name); assert.equal(steps.length, 1);
    assert.equal(steps[0].status, 'completed'); assert.equal(steps[0].conclusion, 'success');
  }
  return job;
}

export function packDaily({directory, label, env = process.env, now = new Date()}) {
  assert(dateOK(label), 'invalid snapshot label');
  assert.equal(env.GITHUB_REPOSITORY, DAILY_REPO);
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert(['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME));
  const root = fs.realpathSync(directory), dir = fs.realpathSync(path.join(root, label));
  assert.equal(path.dirname(dir), root, 'snapshot must remain in its output directory');
  const files = {}; let size = 0;
  for (const name of FILES) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) { assert.notEqual(name, 'meta.json'); continue; }
    const stat = fs.lstatSync(file);
    assert(stat.isFile() && !stat.isSymbolicLink(), 'regular snapshot files required');
    size += stat.size; assert(size <= DAILY_LIMIT, 'snapshot handoff size limit');
    const body = fs.readFileSync(file, 'utf8');
    files[name] = {sha256: dailyHash(body), body};
  }
  const payload = {schema_version: 1, kind: 'seo_daily_snapshot', repository: DAILY_REPO,
    workflow: DAILY_WORKFLOW, run_id: String(env.GITHUB_RUN_ID), run_attempt: Number(env.GITHUB_RUN_ATTEMPT),
    source_sha: env.GITHUB_SHA, event: env.GITHUB_EVENT_NAME, observed_at: now.toISOString(), label, files};
  snapshotFromDaily(payload, {now});
  return payload;
}

export function snapshotFromDaily(payload, {now = new Date(), remote = null, gscJobProof = null} = {}) {
  assert.equal(payload.schema_version, 1); assert.equal(payload.kind, 'seo_daily_snapshot');
  assert.equal(payload.repository, DAILY_REPO); assert.equal(payload.workflow, DAILY_WORKFLOW);
  assert.match(payload.run_id ?? '', /^[1-9]\d*$/); assert(Number.isSafeInteger(payload.run_attempt) && payload.run_attempt > 0);
  assert.match(payload.source_sha ?? '', /^[a-f0-9]{40}$/);
  assert(['schedule', 'workflow_dispatch'].includes(payload.event));
  assert(dateOK(payload.label));
  assert(Number.isFinite(Date.parse(payload.observed_at)) && Date.parse(payload.observed_at) <= now.getTime());
  if (remote) {
    assert.equal(remote.repository?.full_name, DAILY_REPO); assert.equal(remote.path, DAILY_WORKFLOW);
    assert.equal(remote.head_branch, 'main'); assert.equal(remote.status, 'completed');
    if (remote.conclusion !== 'success') {
      const job = verifyDailyJobProof(gscJobProof, {remote, now});
      assert(Date.parse(payload.observed_at) >= Date.parse(job.started_at)
        && Date.parse(payload.observed_at) <= Date.parse(job.completed_at), 'observation outside GSC job');
    }
    assert.equal(String(remote.id), payload.run_id); assert.equal(remote.run_attempt, payload.run_attempt);
    assert.equal(remote.head_sha, payload.source_sha); assert.equal(remote.event, payload.event);
    assert(Date.parse(payload.observed_at) >= Date.parse(remote.run_started_at)
      && Date.parse(payload.observed_at) <= Date.parse(remote.updated_at), 'observation outside remote execution');
  }
  assert(payload.files && typeof payload.files === 'object');
  let size = 0;
  const parsed = {};
  for (const [name, entry] of Object.entries(payload.files)) {
    assert(FILES.includes(name), 'unexpected snapshot file'); assert.equal(typeof entry.body, 'string');
    size += Buffer.byteLength(entry.body); assert(size <= DAILY_LIMIT);
    assert.equal(dailyHash(entry.body), entry.sha256, 'snapshot bytes changed');
    parsed[name] = JSON.parse(entry.body);
  }
  const meta = parsed['meta.json']; assert(meta && meta.label === payload.label);
  assert.equal(meta.bigquery?.project, 'yurika-simplememo'); assert.equal(meta.bigquery?.dataset, 'searchconsole');
  const buckets = {};
  for (const kind of BUCKET_KINDS) {
    const rows = parsed[kind + '.json'] ?? []; assert(Array.isArray(rows));
    const seen = new Set();
    for (const row of rows) {
      const ai = kind.endsWith('-aio');
      assert(Number.isSafeInteger(row.impressions) && row.impressions >= 0);
      if (!ai) {
        assert(Number.isSafeInteger(row.clicks) && row.clicks >= 0 && row.clicks <= row.impressions);
        assert(row.impressions === 0 || Number.isFinite(row.position) && row.position >= 1);
        assert(row.impressions === 0 || Math.abs(row.ctr - row.clicks / row.impressions) < 1e-12);
      }
      const keys = kind === 'query-pages' ? ['query', 'page'] : [kind.replace(/-aio$/, '').replace(/ies$/, 'y').replace(/s$/, '')];
      assert(keys.every(k => typeof row[k] === 'string'));
      const key = JSON.stringify(keys.map(k => row[k])); assert(!seen.has(key), 'duplicate dimension row'); seen.add(key);
      if (row.page) assert(row.page.startsWith('/') && !row.page.startsWith('//')
        && new URL(row.page, 'https://simplememofast.com').origin === 'https://simplememofast.com');
    }
    buckets[kind] = rows;
  }
  assert.equal(inspectSnapshot(meta, buckets.dates, now).state, 'ready');
  const canonical = buildMeta({label: payload.label, buckets, period: meta.period_start + '..' + meta.period_end,
    source: meta.source, extra: {bigquery: meta.bigquery}});
  for (const key of ['row_counts', 'complete_window', 'aio', 'totals', 'ctr_curve', 'ctr_curve_source',
    'ctr_curve_coverage', 'ctr_curve_derived_positions', 'ctr_curve_segments', 'ctr_curve_calibration'])
    assert.deepEqual(meta[key], canonical[key], 'canonical snapshot derivation differs');
  return {label: payload.label, meta, queries: buckets.queries, pages: buckets.pages, dates: buckets.dates,
    queryPages: buckets['query-pages'], pagesAio: buckets['pages-aio']};
}

export function retainedDaily({stateRoot, now = new Date()}) {
  const dir = path.join(stateRoot, 'data/seo-daily'), file = path.join(dir, 'latest.json');
  if (!fs.existsSync(file)) return null;
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  const {snapshot} = verifyDailySnapshot(dir, receipt, now);
  return {snapshot, receipt};
}

function verifyDailySnapshot(dir, receipt, now) {
  assert.equal(receipt.status, 'verified');
  assert.equal(receipt.source, 'gsc_daily_handoff');
  assert(receipt.remote && typeof receipt.remote === 'object', 'verified remote provenance required');
  const output = fs.realpathSync(receipt.output), root = fs.realpathSync(dir);
  assert(output.startsWith(root + path.sep));
  assert(fs.statSync(output).size <= DAILY_LIMIT * 2);
  const bytes = fs.readFileSync(output); assert.equal(dailyHash(bytes), receipt.sha256);
  const payload = JSON.parse(bytes), snapshot = snapshotFromDaily(payload, {now, remote: receipt.remote, gscJobProof: receipt.gsc_job_proof});
  assert.equal(String(receipt.run_id), payload.run_id); assert.equal(receipt.source_commit, payload.source_sha);
  assert.deepEqual(receipt.window, {start: snapshot.meta.period_start, end: snapshot.meta.period_end});
  return {snapshot, observedAt: payload.observed_at};
}

// Only for a registered historical follow-up. The current detector above must
// continue to enforce freshness against its actual observation clock.
export function archivedDaily({stateRoot, run, windows, now = new Date()}) {
  assert(typeof run === 'string' && /^[1-9]\d*-[1-9]\d*$/.test(run), 'Expected a daily run and attempt');
  const root = path.join(stateRoot, 'data/seo-daily'), dir = path.join(root, run);
  const file = path.join(dir, 'receipt.json'), output = path.join(dir, 'snapshot.json');
  function check(target, directory, maximum = 0) {
    const st = fs.lstatSync(target);
    assert(directory ? st.isDirectory() : st.isFile() && st.size <= maximum);
    assert.equal(st.uid, process.getuid());
    assert.equal(st.mode & 0o077, 0, 'Daily review inputs must be private');
  }
  for (const folder of [path.join(stateRoot, 'data'), root, dir]) check(folder, true);
  check(file, false, 2 * 1024 ** 2);
  const bytes = fs.readFileSync(file), receipt = JSON.parse(bytes);
  assert.equal(receipt.schema_version, 1);
  assert.equal(receipt.new_queries, 0);
  assert.equal(receipt.run_id + '-' + receipt.remote?.run_attempt, run);
  // The collector records the physical directory (e.g. /private/var on macOS).
  // Resolve only the checked directory, never a path supplied by the receipt.
  assert.equal(receipt.output, path.join(fs.realpathSync(dir), 'snapshot.json'));
  assert.equal(receipt.status, 'verified');
  assert.equal(receipt.source, 'gsc_daily_handoff');
  const captured = new Date(receipt.collected_at);
  assert(Number.isFinite(+captured) && +captured <= +now && +captured >= Date.parse(receipt.remote.updated_at));
  assert(dateOK(receipt.window?.start) && dateOK(receipt.window?.end));
  if (!windows.has(receipt.window.start + '..' + receipt.window.end)) return null;
  check(output, false, DAILY_LIMIT * 2);
  const {snapshot, observedAt} = verifyDailySnapshot(dir, receipt, captured);
  return {snapshot, observedAt, files: [
    {name: run + '/receipt.json', sha256: dailyHash(bytes)},
    {name: run + '/snapshot.json', sha256: receipt.sha256},
  ]};
}
