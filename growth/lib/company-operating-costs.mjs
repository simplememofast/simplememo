// Evidence about coverage of the existing cost ledger, not a second spend
// ledger. The Actions run number lives in external_ref, not the local run_id.
import { digest } from './company-metrics.mjs';

function githubId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) ? value : null;
}

function byId(rows, key) {
  const groups = new Map();
  for (const item of rows) {
    const id = githubId(item?.[key]);
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return groups;
}

export function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day)
    && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}

const outcome = new Set(['shipped', 'no_artifact', 'failed', 'cancelled']);

export function operatingCosts({ runs, costs, now }) {
  if (!Array.isArray(runs?.runs) || !Array.isArray(costs?.runs)) return { state: 'ledger_unavailable' };
  const today = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
  const attempts = byId(runs.runs, 'external_ref'), charges = byId(costs.runs, 'run_id');
  const months = new Map(), records = [];
  const validDate = row => validDay(row?.date_jst) && row.date_jst <= today;
  const validCharge = c => validDate(c) && c.route === 'actions' && githubId(c.run_id)
    && Number.isFinite(c.total_cost_usd) && c.total_cost_usd >= 0;
  function bucket(row) {
    const key = row.date_jst.slice(0, 7);
    if (!months.has(key)) months.set(key, { month_jst: key, attempted: 0, linked: 0,
      other_route: 0, no_github_id: 0, missing_charge: 0, conflicting_attempts: 0,
      charge_rows: 0, analysis_only: 0, unresolved_charges: 0, first_day_attempts: 0, first_day_charges: 0 });
    return months.get(key);
  }
  const linked = new Set();
  let invalidRuns = 0, invalidCharges = 0;
  for (const run of runs.runs) {
    if (!validDate(run) || typeof run.attempted !== 'boolean') { invalidRuns++; continue; }
    if (!run.attempted) continue;
    const b = bucket(run);
    b.attempted++;
    if (run.date_jst.endsWith('-01')) b.first_day_attempts++;
    const id = githubId(run.external_ref);
    records.push(['run', run.date_jst, run.route, id, run.outcome]);
    if (run.route !== 'actions') { b.other_route++; continue; }
    if (!id) { b.no_github_id++; continue; }
    const matches = charges.get(id) ?? [];
    const c = matches[0];
    if (!matches.length) { b.missing_charge++; continue; }
    if (matches.length !== 1 || attempts.get(id).length !== 1 || !validCharge(c)
      || c.date_jst !== run.date_jst || !outcome.has(run.outcome)
      || c.task_kind === 'analysis' || (c.outcome != null && c.outcome !== run.outcome)) {
      b.conflicting_attempts++;
      continue;
    }
    b.linked++;
    linked.add(c);
  }
  for (const charge of costs.runs) {
    if (!validCharge(charge)) { invalidCharges++; continue; }
    const b = bucket(charge);
    b.charge_rows++;
    if (charge.date_jst.endsWith('-01')) b.first_day_charges++;
    const id = githubId(charge.run_id);
    records.push(['charge', charge.date_jst, id, charge.task_kind, charge.outcome, charge.total_cost_usd]);
    if (linked.has(charge)) continue;
    if (charge.task_kind === 'analysis' && charge.outcome == null && !attempts.has(id)
      && charges.get(id).length === 1) b.analysis_only++;
    else b.unresolved_charges++;
  }
  // Only the proof changes on an amount correction. No identifiers or costs
  // are needed in the review. A later note or different row order is quiet.
  return { state: 'observed_ledger_only', invalid_runs: invalidRuns, invalid_charges: invalidCharges,
    evidence_sha256: digest(records.map(r => JSON.stringify(r)).sort()),
    months: [...months.values()].sort((a, b) => a.month_jst.localeCompare(b.month_jst)) };
}
