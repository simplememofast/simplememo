// Read existing iOS producer outputs at one immutable revision. These checks
// are diagnostic. They cannot start collection, infer consent or prove cash.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mirrorFrom } from '../scripts/revenue-series.mjs';
import { validDay } from './company-operating-costs.mjs';
import { searchColumnState } from '../../scripts/lib/asc-search-columns.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const hex = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const report = 'App Store Purchases Standard';
const unavailable = () => ({ state: 'unverified' });

// Same recursive key ordering as the ASC purchases producer.
const canonical = value => sha(JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v));

function boundSource(data, schema) {
  assert(data?.schema === schema && data.app_id === '6758438948' && data.report === report);
}

function monthlyWitness(period, readSource) {
  const id = period?.provenance?.instance_id;
  assert(uuid(id));
  const raw = readSource('data/revenue/period-instances/monthly/' + id + '.json');
  const instance = JSON.parse(raw);
  boundSource(instance, 'asc_purchases_instance_v1');
  assert(instance.granularity === 'MONTHLY' && instance.instance_id === id);
  assert(instance.aggregates_sha256 === canonical(instance.days));
  assert(validDay(period.from) && Object.hasOwn(instance.days, period.from));
  return { instance_id: id, processing_date: instance.processing_date, from: period.from,
    aggregates_sha256: instance.aggregates_sha256, values_sha256: canonical(instance.days[period.from]),
    source_sha256: sha(raw) };
}

// Only report the presence of the reviewed stop declarations. A changed,
// missing or ambiguous source never means the deployed app is measuring.
function captureWitness(readSource) {
  const gate = readSource('SimpleMemo/CaptureAdmissionRuntime.swift');
  const flags = readSource('SimpleMemo/FeatureFlags.swift');
  const paused = (text, name, suffix) => {
    const lines = text.split('\n').filter(line => line.includes('static let ' + name)).map(line => line.trim());
    return lines.length === 1 && lines[0] === 'static let ' + name + suffix;
  };
  const disabled = gate.includes('enum CaptureUsagePurposeGate {') && flags.includes('enum FeatureFlags {')
    && paused(gate, 'permitsNewMeasurement', ' = false')
    && paused(flags, 'analyticsEventEnabled', ': Bool = false')
    && paused(flags, 'captureObservationEnabled', ': Bool = false');
  return { state: disabled ? 'stop_declarations_present' : 'review_source',
    gate_sha256: sha(gate), flags_sha256: sha(flags) };
}

// A later sync or a comment-only edit does not change the measured window.
function mirrorDigest(mirror) {
  const { $comment, synced_at, ...observations } = mirror;
  return canonical(observations);
}

// Only attest receipt of the two reports. The iOS owner independently
// validates the expected week, published versions, denominators and rates.
function weeklyWitness(readSource) {
  const manifest = readSource('data/asc-release-health/retrieval.json');
  const sessions = readSource('data/asc-release-health/app-sessions-standard.json');
  const run = JSON.parse(manifest);
  assert(run.schema === 'asc_release_health_retrieval_v1' && run.app_id === '6758438948');
  assert(run.granularity === 'WEEKLY' && run.error_stage === null);
  const result = { started_at: run.started_at, finished_at: run.finished_at,
    manifest_sha256: sha(manifest), sessions_sha256: sha(sessions) };
  for (const [key, name] of [['sessions', 'App Sessions Standard'], ['crashes', 'App Crashes']]) {
    const entry = run.reports[name];
    assert(entry.requested === true && entry.catalog_present === true
      && entry.weekly_started === true && entry.weekly_completed === true);
    result[key] = entry.state;
  }
  const s = JSON.parse(sessions);
  checkHealthReport(s, 'App Sessions Standard', 'Sessions', result.sessions);
  result.sessions_at = s.fetched_at;
  return result;
}

function checkHealthReport(doc, name, metric, expected) {
  assert(doc.report === name && doc.state === expected && ['ok', 'not_received', 'no_rows'].includes(expected));
  assert(doc.app_id === undefined || doc.app_id === '6758438948');
  if (expected === 'not_received') return;
  assert(doc.schema === 'asc_release_health_weekly_v1' && doc.app_id === '6758438948'
    && doc.metric === metric && doc.granularity === 'WEEKLY' && validDay(doc.processing_date));
  assert.deepEqual(doc.devices, ['iPhone', 'iPad']);
}

function weeklyHealth(w, crashes, collected, now) {
  assert(hex(w.manifest_sha256) && hex(w.sessions_sha256));
  checkHealthReport(crashes, 'App Crashes', 'Crashes', w.crashes);
  assert(['ok', 'not_received', 'no_rows'].includes(w.sessions));
  const finished = timestamp(w.finished_at, Date.parse(collected));
  const start = timestamp(w.started_at, finished);
  const earliest = Math.min(timestamp(w.sessions_at, finished), timestamp(crashes.fetched_at, finished));
  assert(earliest >= start);
  return { state: w.sessions === 'ok' && w.crashes === 'ok' ? 'check_ios_gate' : 'report_gap',
    sessions: w.sessions, crashes: w.crashes, as_of: w.finished_at, older_than_24h: now.getTime() - earliest > 86400000,
    comparable_crash_rate: null };
}

export function ascWitnesses(latest, readSource) {
  const result = { capture: unavailable(), monthly: {}, daily: null, weekly: null };
  try { result.weekly = weeklyWitness(readSource); } catch { /* optional paired health retrieval */ }
  try { result.capture = captureWitness(readSource); } catch { /* optional source */ }
  try {
    const raw = readSource('data/revenue/series.json');
    const mirror = mirrorFrom(JSON.parse(raw), null);
    if (mirror?.schema === 'revenue_observation_mirror_v2') result.daily = {
      source_sha256: sha(raw), mirror_sha256: mirrorDigest(mirror), observed_at: mirror.source_generated_at };
  } catch { /* the rolling series is independent of the calendar instances */ }
  for (const key of ['previous', 'current']) {
    try { result.monthly[key] = monthlyWitness(latest.granularities.MONTHLY[key], readSource); }
    catch { result.monthly[key] = null; }
  }
  return result;
}

function timestamp(value, until) {
  assert(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value));
  const t = Date.parse(value);
  const expected = value.includes('.') ? value : value.slice(0, -1) + '.000Z';
  assert(t <= until && new Date(t).toISOString() === expected);
  return t;
}

function readPrivate(directory, file) {
  const fd = fs.openSync(path.join(directory, file), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    assert(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() && !(stat.mode & 0o077));
    assert(stat.size > 0 && stat.size <= 4 * 1024 * 1024);
    const bytes = fs.readFileSync(fd);
    assert.equal(bytes.length, stat.size);
    return { data: JSON.parse(bytes), hash: sha(bytes) };
  } finally { fs.closeSync(fd); }
}

function sourceReader(root, now) {
  const directory = path.join(root, 'data/asc');
  for (const dir of [root, path.join(root, 'data'), directory]) {
    const s = fs.lstatSync(dir);
    assert(s.isDirectory() && s.uid === process.getuid() && !(s.mode & 0o077));
  }
  const { data: receipt } = readPrivate(directory, 'receipt.json');
  assert(receipt.source === 'app_store_connect' && receipt.status === 'reused_existing_outputs');
  assert(typeof receipt.commit === 'string' && /^[a-f0-9]{40}$/.test(receipt.commit));
  const collected = timestamp(receipt.collected_at, now.getTime());
  const load = file => {
    const matches = receipt.artifacts.filter(a => a.path === file);
    assert(matches.length === 1 && hex(matches[0].sha256));
    const { data, hash } = readPrivate(directory, path.basename(file));
    assert(matches[0].local_sha256 === hash);
    const observed = data.fetched_at ?? data.generated_at;
    assert(matches[0].observed_at === observed);
    timestamp(observed, collected);
    return data;
  };
  return { receipt, directory, load };
}

// The acquisition record hashes the normalized local reports separately
// from the producer's Git blobs. Only read the two fixed daily filenames.
function downloadColumns({ directory, receipt }, status) {
  const result = { standard: 'unverified', detailed: 'unverified' };
  const file = 'site-acquisition.json';
  const links = receipt.artifacts.filter(a => a?.path === file);
  if (links.length !== 1 || links[0].observed_at !== status.fetched_at) return result;
  let acquisition;
  try { acquisition = readPrivate(directory, file); } catch { return result; }
  const { data, hash } = acquisition;
  if (hash !== links[0].sha256 || data?.schema_version !== 1 || data.commit !== receipt.commit ||
      data.observed_at !== status.fetched_at || data.collected_at !== receipt.collected_at ||
      !['partial', 'observed_reports'].includes(data.state) || !Array.isArray(data.artifacts) ||
      !Array.isArray(status.reports)) return result;
  for (const variant of ['Standard', 'Detailed']) {
    const key = variant.toLowerCase(), slug = 'app-downloads-' + key;
    const name = 'App Downloads ' + variant;
    const source = 'data/asc/' + status.date + '/' + slug + '.json';
    const local = 'acquisition-' + slug + '.json';
    try {
      const refs = data.artifacts.filter(a => a.local_file === local || a.path === source);
      assert(refs.length === 1 && refs[0].path === source && refs[0].local_file === local && hex(refs[0].source_sha256));
      const reports = status.reports.filter(r => r.slug === slug || r.name === name);
      assert(reports.length === 1 && reports[0].slug === slug && reports[0].name === name);
      const raw = readPrivate(directory, local), report = raw.data;
      assert(raw.hash === refs[0].sha256 && report.report === name &&
        report.processing_date === reports[0].processing_date && report.row_count === reports[0].rows);
      result[key] = searchColumnState(status, report);
    } catch { /* preserve evidence from the other report */ }
  }
  return result;
}

function catalog(status) {
  assert(['partial', 'complete'].includes(status.state) && validDay(status.date));
  assert(status.date <= status.fetched_at.slice(0, 10));
  assert(Array.isArray(status.available_reports) && status.available_reports.length);
  const names = status.available_reports.map(name => name.trim());
  assert(names.every(Boolean));
  assert.equal(new Set(names).size, names.length);
  const unrelated = new Set(['Spotlight Query Performance', 'Visual Intelligence Image Search Usage']);
  const candidates = names.filter(name => !unrelated.has(name) && /keyword|search|quer(y|ies)|\bterms?\b/i.test(name));
  return { state: candidates.length ? 'review_columns' : 'no_title_candidate',
    as_of: status.fetched_at, source_state: status.state, reports: names.length,
    candidates: candidates.length, catalog_sha256: canonical([...names].sort()), organic_terms: null };
}

function observedMonth(p, proof, first, last, latestProcessing) {
  assert(p.from === first && p.to === last && p.calendar_days === Number(last.slice(-2)));
  if (p.state === 'not_observed' || p.state === 'conflicting_instances') {
    assert(p.totals == null);
    return { from: first, to: last, state: p.state };
  }
  const source = p.provenance;
  assert(p.state === 'complete' && source.state === 'observed' && uuid(source.instance_id));
  assert(proof.from === first && proof.instance_id === source.instance_id && hex(proof.source_sha256));
  assert(validDay(source.processing_date) && source.processing_date > last && source.processing_date <= latestProcessing);
  assert(source.processing_date === proof.processing_date && hex(source.aggregates_sha256)
    && source.aggregates_sha256 === proof.aggregates_sha256 && canonical(source.values) === proof.values_sha256);
  assert.deepEqual(p.totals, source.values.metrics);
  assert(Number.isSafeInteger(p.totals.purchases) && Array.isArray(source.values.groups) && source.values.groups.length);
  for (const v of [p.totals.proceeds_usd, p.totals.sales_usd])
    assert(typeof v === 'string' && v.length <= 32 && /^-?\d+(\.\d+)?$/.test(v));

  const d = p.daily_comparison;
  const excluded = [d.missing_dates, d.conflicting_dates, d.provisional_dates];
  assert(excluded.every(Array.isArray));
  const dates = excluded.flat();
  assert(new Set(dates).size === dates.length && dates.every(day => validDay(day) && first <= day && day <= last));
  assert(d.complete_observed_days === p.calendar_days - dates.length);
  assert(d.observed_days === d.complete_observed_days + d.provisional_dates.length);
  assert.equal(d.state, dates.length ? 'incomplete' : 'complete');
  return { state: 'verified_monthly_estimate', from: first, to: last, calendar_days: p.calendar_days,
    complete_daily_days: d.complete_observed_days, missing_days: d.missing_dates.length,
    provisional_days: d.provisional_dates.length, conflicting_days: d.conflicting_dates.length,
    source_digest: proof.values_sha256, daily_gaps_digest: canonical(excluded.map(list => [...list].sort())) };
}

function purchases(latest, retrieval, proofs, now) {
  boundSource(latest, 'asc_purchase_periods_v1');
  boundSource(retrieval, 'asc_purchase_period_retrieval_v1');
  assert.equal(latest.timezone, 'UTC');
  timestamp(retrieval.fetched_at, Date.parse(latest.generated_at));
  const got = retrieval.granularities.MONTHLY;
  assert(got.state === 'fetched' && Number.isSafeInteger(got.instance_count) && got.instance_count > 0);
  assert(validDay(got.latest_processing_date) && got.latest_processing_date <= retrieval.fetched_at.slice(0, 10));
  const anchor = new Date(latest.generated_at);
  const day = (offset, number) => new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + offset, number))
    .toISOString().slice(0, 10);
  const periods = ['previous', 'current'].map((key, i) => {
    const first = day(i - 2, 1), last = day(i - 1, 0);
    try { return observedMonth(latest.granularities.MONTHLY[key], proofs[key], first, last, got.latest_processing_date); }
    catch { return { from: first, to: last, state: 'unverified' }; }
  });
  return { state: 'source_checked', as_of: latest.generated_at, periods,
    latest_closed_month: now.toISOString().slice(0, 7) === latest.generated_at.slice(0, 7) };
}

export function ascEvidence({ stateRoot, now, mirror }) {
  const result = { capture: unavailable(), catalog: unavailable(), purchases: unavailable(), daily: unavailable(),
    release_health: unavailable() };
  let inputs;
  try { inputs = sourceReader(stateRoot, now); } catch { return result; }
  const { receipt, load } = inputs;
  result.commit = receipt.commit;
  result.collected_at = receipt.collected_at;
  const proofs = receipt.execution_witnesses;
  try {
    result.release_health = weeklyHealth(proofs.weekly, load('data/asc-release-health/app-crashes.json'), receipt.collected_at, now);
  } catch { /* an incomplete retrieval is not zero crashes */ }
  const capture = proofs?.capture;
  if (['stop_declarations_present', 'review_source'].includes(capture?.state)
    && hex(capture.gate_sha256) && hex(capture.flags_sha256)) result.capture = { state: capture.state };
  try {
    const daily = proofs.daily;
    assert(hex(daily.source_sha256) && hex(daily.mirror_sha256));
    timestamp(daily.observed_at, Date.parse(receipt.collected_at));
    result.daily = daily.mirror_sha256 === mirrorDigest(mirror) && mirror.source_generated_at === daily.observed_at
      ? { state: 'matched', as_of: daily.observed_at, coverage: mirror.coverage }
      : { state: 'mirror_mismatch' };
  } catch { /* no verified mirror */ }
  try {
    const status = load('data/asc/status.json');
    result.catalog = catalog(status);
    result.catalog.download_columns = downloadColumns(inputs, status);
  } catch { /* independent of purchases and the title inventory */ }
  try {
    result.purchases = purchases(load('data/revenue/periods/latest.json'),
      load('data/revenue/period-retrieval.json'), proofs?.monthly, now);
  } catch { /* preserve other verified evidence */ }
  return result;
}
