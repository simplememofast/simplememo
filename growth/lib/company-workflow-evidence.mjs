// A coverage entry can cite a disabled workflow or one with a failed run.
// Keep the observed reference separate from the executor, score and retry policy.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { todayJst, validate as validateRuns } from '../../scripts/autopilot-runs.mjs';

const workflow = /^(?:\.\.\/(simplememo-(?:api|ios))\/)?\.github\/workflows\/[a-zA-Z0-9_.-]+\.ya?ml$/;
const day = 86400000;
const hex = /^[a-f0-9]{40}$/;
function inputTime(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s)) return NaN;
  const date = s.slice(0, 10), utc = Date.parse(date);
  return Number.isFinite(utc) && new Date(utc).toISOString().startsWith(date) ? Date.parse(s) : NaN;
}

// Use complete JST dates. As in activeStreaks, a no_run entry takes precedence
// over a skipped route on the same day. No entry means no observation.
function recentAbsence(doc, now) {
  const unknown = { state: 'unverified' };
  try {
    if (validateRuns(doc).length) return unknown;
    const today = todayJst(now), days = new Map();
    for (const r of doc.runs) {
      const date = new Date(r.date_jst + 'T00:00:00Z');
      if (date.toISOString().slice(0, 10) !== r.date_jst || r.date_jst > today) return unknown;
      days.set(r.date_jst, days.get(r.date_jst) || r.outcome === 'no_run');
    }
    const previous = d => new Date(Date.parse(d) - day).toISOString().slice(0, 10);
    const through = previous(today);
    if (!days.has(through)) return { state: 'missing_day', through };
    if (!days.get(through)) return { state: 'no_absence_entry', through };
    let from = through, count = 1;
    while (days.get(previous(from))) { from = previous(from); count++; }
    return { state: 'no_run', through, from, days: count, preceding_day_recorded: days.has(previous(from)) };
  } catch { return unknown; }
}

// Verify the frozen GitHub observation. A new registry build is not a new
// workflow observation. Never follow a file path supplied by a registry row.
function snapshot(stateRoot, registry, now) {
  try {
    const sources = registry.discovery_surfaces.filter(s => s.id === 'github.json');
    if (registry.schema_version !== 1 || sources.length !== 1 || sources[0].state !== 'observed') return null;
    const source = sources[0], at = inputTime(source.observed_at);
    if (!(at <= inputTime(registry.generated_at) && inputTime(registry.generated_at) <= now.getTime())) return null;
    const file = path.join(stateRoot, 'discovery/github.json');
    if (!fs.lstatSync(path.dirname(file)).isDirectory() || !fs.lstatSync(file).isFile()) return null;
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== source.sha256) return null;
    const data = JSON.parse(bytes);
    if (data.observed_at !== source.observed_at || !Array.isArray(data.workflows)) return null;
    return data;
  } catch { return null; }
}

function classify(source, file) {
  const repo = workflow.exec(file)[1] ?? 'simplememo';
  const name = file.replace(/^\.\.\/[^/]+\//, '');
  const matches = source.workflows.filter(w => w?.repo === repo && w.path === name);
  const w = matches[0];
  if (matches.length !== 1 || !Number.isSafeInteger(w.id) || w.id <= 0 || typeof w.sha !== 'string' || !hex.test(w.sha)
    || w.definition_present !== true || source.workflows.some(x => x !== w && x?.repo === repo && x.id === w.id))
    return 'unverified';
  if (['disabled_manually', 'disabled_inactivity'].includes(w.state)) return 'disabled';
  if (w.state !== 'active' || !Array.isArray(w.observed_runs)) return 'unverified';
  if (!w.observed_runs.length) return 'no_observed_run';
  const latest = [...w.observed_runs].sort((a, b) => inputTime(b?.created_at) - inputTime(a?.created_at));
  const r = latest[0];
  if (latest.some(x => !(inputTime(x?.created_at) <= inputTime(x?.updated_at)
    && inputTime(x.updated_at) <= inputTime(source.observed_at))) ||
    (latest.length > 1 && inputTime(r.created_at) === inputTime(latest[1].created_at))) return 'unverified';
  if (!Number.isSafeInteger(r.id) || r.id < 1 || !Number.isSafeInteger(r.run_attempt) || r.run_attempt < 1 ||
    r.html_url !== 'https://github.com/simplememofast/' + repo + '/actions/runs/' + r.id ||
    typeof r.head_sha !== 'string' || !hex.test(r.head_sha))
    return 'unverified';
  if (r.status !== 'completed') return 'other';
  return ['failure', 'success'].includes(r.conclusion) ? r.conclusion : 'other';
}

export function workflowEvidence({ ledger, registry, stateRoot, runs, now }) {
  const autopilot = recentAbsence(runs, now);
  const source = snapshot(stateRoot, registry, now);
  if (!source || !Array.isArray(ledger) || !ledger.length) return { state: 'unverified', autopilot };
  // Use only direct workflow names. Shared scripts and old row numbers in
  // autonomy_contribution do not prove which path a task currently takes.
  const credited = ledger.filter(t => t.current_score_contribution.numerator === 1);
  const files = new Map();
  for (const task of credited) {
    if (!Array.isArray(task.evidence)) return { state: 'unverified', autopilot };
    for (const file of new Set(task.evidence)) {
      if (typeof file !== 'string' || !workflow.test(file)) continue;
      if (!files.has(file)) files.set(file, { file, state: classify(source, file), task_indices: [] });
      files.get(file).task_indices.push(task.source_index);
    }
  }
  const references = [...files.values()].sort((a, b) => a.file.localeCompare(b.file, 'en'));
  const count = entries => new Set(entries.flatMap(e => e.task_indices)).size;
  const by_state = {};
  for (const state of ['disabled', 'failure', 'no_observed_run', 'unverified', 'success', 'other']) {
    by_state[state] = count(references.filter(e => e.state === state));
  }
  return { state: 'observed', observed_at: source.observed_at, credited: credited.length,
    directly_linked: count(references), by_state, references, autopilot };
}

export function workflowMaterial(value) {
  if (!value) return null;
  const { observed_at, autopilot, ...context } = value;
  // One incident remains one incident while only its duration advances.
  return { ...context, autopilot: { state: autopilot.state, from: autopilot.from,
    preceding_day_recorded: autopilot.preceding_day_recorded } };
}

export function workflowReport(value) {
  if (!value) return [];
  const lines = ['', '## Workflow references in the AI execution count', ''];
  if (value.state === 'observed') {
    const { credited, directly_linked, by_state: n } = value;
    lines.push(
      '- ' + directly_linked + ' of ' + credited + ' credited tasks cite a workflow directly. GitHub snapshot: ' +
        value.observed_at + '.',
      '- Tasks citing a disabled workflow: ' + n.disabled + '. Citing a latest observed failure: ' + n.failure +
        '. No run in the observed window: ' + n.no_observed_run + '. Unverified reference: ' + n.unverified + '.',
      '- Counts can overlap. Check alternative routes and actual outputs before judging a task. No retry or score change.');
  } else lines.push('- The GitHub snapshot or task inventory could not be verified.');
  const a = value.autopilot;
  if (a.state === 'no_run') lines.push('- Autopilot recorded no_run for ' + a.days +
    ' consecutive completed JST days from ' + a.from + ' through ' + a.through + '.');
  if (a.state === 'missing_day') lines.push('- No autopilot ledger entry for ' + a.through + ' JST. Execution is unknown.');
  if (a.state === 'unverified') lines.push('- The autopilot run history could not be verified.');
  return lines;
}
