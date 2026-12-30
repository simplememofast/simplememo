import { ascEvidence } from './company-asc-evidence.mjs';
import { operatingCosts } from './company-operating-costs.mjs';
import { nativeCounterCoverage } from './company-resource-usage.mjs';
import { accountingReadiness, accountingReport } from './company-accounting.mjs';

// These diagnostics have no write path to coverage, decisions, or a release.
function controlEvidence(experiments) {
  if (!Array.isArray(experiments)) return { state: 'unverified' };
  const kinds = { holdout: 0, pre_post: 0, none: 0, unknown: 0 };
  const registered = [];
  for (const record of experiments) {
    const kind = record.ownership_record?.control?.kind;
    if (Object.hasOwn(kinds, kind)) kinds[kind]++;
    else kinds.unknown++;
    if (kind === 'holdout') registered.push({ id: record.id, status: record.legacy_status });
  }
  return { state: registered.length ? 'inspect_assignment_and_outcomes' : 'no_registered_holdout',
    ledger_rows: experiments.length, declarations: kinds, registered, incremental_effect: null };
}

export function executionInputs({ stateRoot, now, mirror, runs, costs, experiments }) {
  const apple = ascEvidence({ stateRoot, now, mirror });
  const operating = operatingCosts({ runs, costs, now });
  return { apple, operating, native_counters:nativeCounterCoverage({stateRoot, runs, now}), controls: controlEvidence(experiments),
    accounting:accountingReadiness({stateRoot, now}),
    gross_profit: null, payback: null, cac: null, ltv: null,
    outside_verified_scope: ['settled_receipts', 'same_period_allocated_ai_costs', 'acquisition_and_retention_cohorts'] };
}

export function executionInputMaterial(inputs) {
  if (!inputs) return null;
  const { apple, native_counters, accounting, ...other } = inputs;
  if (accounting) {
    const {observed_at, ...sample} = accounting;
    other.accounting = sample;
  }
  if (native_counters) {
    const {observed_at, ...coverage} = native_counters;
    other.native_counters = coverage;
  }
  const { capture, catalog, daily, purchases, release_health } = apple;
  const withoutClock = ({ as_of, ...values }) => values;
  return { ...other, capture, catalog: withoutClock(catalog), daily: withoutClock(daily),
    release_health: withoutClock(release_health), purchases: withoutClock(purchases) };
}

function searchColumnReport(columns) {
  const label = {
    column_absent: 'no Search Term column', empty_report: 'no rows', missing_dimensions: 'missing comparison dimensions',
    inspect_rows: 'Search Term column present', unverified: 'unverified',
  };
  const detail = ['standard', 'detailed'].map(k => k + ' (' + (label[columns?.[k]] ?? label.unverified) + ')');
  const action = Object.values(columns ?? {}).includes('inspect_rows')
    ? ' Inspect the private rows for organic source, date and territory before comparing queries.' : '';
  return '- Daily App Downloads checks cover ' + detail.join(' and ') + '.' + action;
}

export function executionInputReport(inputs) {
  if (!inputs) return [];
  const { apple, operating, controls } = inputs;
  const { capture, catalog, daily, purchases, release_health: health } = apple;
  const lines = ['', '## Evidence still needed for handover', '',
    accountingReport(inputs.accounting),
    capture.state === 'stop_declarations_present'
      ? '- Capture measurement remains disabled in the inspected source. Verify consent and deployment separately.'
      : '- Recheck the capture settings in the original source before assuming any measurement.',
    health.as_of
      ? `- As of ${health.as_of}${health.older_than_24h ? ' (stale)' : ''}, the weekly session report was ${health.sessions.replaceAll('_', ' ')} and the crash report was ${health.crashes.replaceAll('_', ' ')}. Check comparability in the iOS release gate.`
      : '- The weekly crash and session reports could not be verified together.',
    controls.declarations
      ? `- The experiment ledger has ${controls.declarations.holdout} declared holdouts in ${controls.ledger_rows} records. Check assignment and outcomes in each group before estimating incremental effects.`
      : '- The experiment ledger could not be verified.',
    catalog.reports
      ? `- The ${catalog.source_state} App Store catalog had ${catalog.reports} titles as of ${catalog.as_of}. `
        + (catalog.candidates ? `Inspect ${catalog.candidates} candidate reports for organic search terms.` : 'No title identified a candidate for organic search terms.')
      : '- The App Store catalog could not be verified.',
    searchColumnReport(catalog.download_columns),
    daily.coverage
      ? `- The daily purchase series has ${daily.coverage.complete_days}/28 complete days from ${daily.coverage.from} through ${daily.coverage.to} UTC.`
      : '- The daily series could not be matched to the published coverage record.',
    '', '### Monthly purchase estimates', ''];
  if (!purchases.periods) lines.push('The calendar reports could not be verified.');
  if (purchases.latest_closed_month === false) lines.push('The latest closed UTC month is not included in this snapshot.');
  for (const p of purchases.periods ?? []) {
    const detail = p.state === 'verified_monthly_estimate'
      ? `. Daily observations cover ${p.complete_daily_days}/${p.calendar_days} complete days with ${p.missing_days} missing, ${p.provisional_days} provisional and ${p.conflicting_days} conflicting` : '';
    lines.push(`- ${p.from} through ${p.to} UTC — ${p.state.replaceAll('_', ' ')}${detail}.`);
  }
  if (operating.months) {
    lines.push('', '### Operating expense records (JST)', '',
      `Validation excluded ${operating.invalid_runs} run records and ${operating.invalid_charges} charges.`,
      '', '| Month | Linked / attempted | Other route | No GitHub ID | Missing charge | Ambiguous | Analysis only | Unresolved charges |',
      '|---|---:|---:|---:|---:|---:|---:|---:|');
    for (const m of operating.months) lines.push(
      `| ${m.month_jst} | ${m.linked}/${m.attempted} | ${m.other_route} | ${m.no_github_id} | ${m.missing_charge} | ${m.conflicting_attempts} | ${m.analysis_only} | ${m.unresolved_charges} |`);
  } else lines.push('Operating expense records are unavailable.');
  const counters = inputs.native_counters;
  if (counters?.state === 'retained') {
    lines.push('', '#### Native usage evidence', '',
      `Retained samples as of ${counters.observed_at}. Collection status is ${counters.collection_status}. Counts cover matching scheduled turns. Failed turns can have samples. No charge or complete usage can be inferred.`, '',
      '| Route | Session references | Ended with a sample | In progress | Missing sample | Missing record | Ambiguous |',
      '|---|---:|---:|---:|---:|---:|---:|');
    for (const [name, group] of [['Primary', counters.primary], ['Secondary', counters.secondary]]) {
      lines.push(`| ${name} | ${group.references} | ${group.ended_with_sample} | ${group.in_progress} | ${group.missing_sample} | ${group.missing_record} | ${group.ambiguous} |`);
    }
  } else if (counters) lines.push('', 'Retained native counter coverage could not be verified.');
  lines.push('', 'JST operating records and UTC calendar estimates have different boundaries. Reconcile settlement, shared and development costs, acquisition and retention before assessing gross profit, CAC, LTV or payback. Missing amounts remain unknown.');
  return lines;
}
