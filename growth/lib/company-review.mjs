import fs from 'node:fs';
import {cronDiagnosticMaterial} from './company-cron-diagnostics.mjs';
import {nativeResourceStatus} from './company-resource-usage.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, digest, compareMetrics } from './company-metrics.mjs';
import { privateState, atomicJson, cadenceKey, opportunities } from './company-loop.mjs';
import {compactMentions} from './company-mentions.mjs';
import {compactCtaMeasurement} from './company-cta-measurement.mjs';
import {bingReport} from './company-bing.mjs';
import {reportFailure,failureReportingSummary} from './company-automation-health.mjs';
import {siteAcquisition,acquisitionReport,acquisitionMaterial} from './company-acquisition.mjs';
import {currentSiteAcquisition} from './company-data.mjs';
import { executionInputMaterial, executionInputReport } from './company-execution-inputs.mjs';
import { workflowMaterial, workflowReport } from './company-workflow-evidence.mjs';

const percent = v => Number.isFinite(v) ? (100 * v).toFixed(2) + '%' : 'unknown';
const value = (m, v) => m.id === 'autonomy_score' && Number.isFinite(v) ? v.toFixed(3) + '/100' : percent(v);

export function summarizeGa4(reports) {
  if(!Array.isArray(reports)) return null;
  const funnel=reports.find(r=>r.file==='ga4-funnel.sql')?.result;
  const quality=reports.find(r=>r.file==='ga4-quality.sql')?.result;
  const sum=(rows,key)=>{
    if(!rows.length || rows.some(r=>r[key]===null || r[key]===undefined || (typeof r[key]==='string' && !/^\d+$/.test(r[key])) || !['number','string'].includes(typeof r[key]) || !Number.isSafeInteger(Number(r[key])) || Number(r[key])<0)) return null;
    const n=rows.reduce((a,r)=>a+Number(r[key]),0);return Number.isSafeInteger(n)?n:null;
  };
  const grouped=(rows,dimensions,counts)=>{
    if(!Array.isArray(rows))return null;
    const groups=new Map();
    for(const row of rows){const key=JSON.stringify(dimensions.map(k=>row[k]??null));if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
    return [...groups.values()].map(group=>Object.fromEntries([...dimensions.map(k=>[k,group[0][k]??null]),...counts.map(k=>[k,sum(group,k)])]));
  };
  const counts=['observed_started_sessions','sessions_with_cta_impression','sessions_with_own_app_click_24h','sessions_with_onelink_click_24h','sessions_with_any_app_route_click_24h','sessions_with_onelink_qa_click_24h'];
  const byChannel=grouped(funnel,['landing_scope','session_channel'],counts);
  for(const g of byChannel??[])g.own_app_click_session_rate_24h=g.observed_started_sessions>0 && g.sessions_with_own_app_click_24h!==null?g.sessions_with_own_app_click_24h/g.observed_started_sessions:null;
  const qualityFields=['recorded_events','events_without_session_key','analytics_storage_denied_events','missing_session_channel_events','cta_version_missing_or_other','click_target_invalid_or_missing','cta_dimensions_incomplete','onelink_version_missing_or_other','onelink_target_invalid_or_missing','onelink_dimensions_incomplete','onelink_qa_scope_mismatch'];
  return {funnel_source_rows:Array.isArray(funnel)?funnel.length:null,by_landing_scope_and_session_channel:byChannel,
    quality_source_rows:Array.isArray(quality)?quality.length:null,quality_by_hostname_scope:grouped(quality,['hostname_scope'],qualityFields),
    quality_observed_event_dates:Array.isArray(quality)?[...new Set(quality.map(r=>r.event_date).filter(d=>typeof d==='string' && /^\d{8}$/.test(d)))].sort():null,
    quality_rows_without_valid_date:Array.isArray(quality)?quality.filter(r=>typeof r.event_date!=='string' || !/^\d{8}$/.test(r.event_date)).length:null,
    quality_period_note:'Quality counts describe observed event dates, including the day after the funnel cohort ends. They are not cohort-session counts; absent event dates do not prove zero events.',
    interpretation:'Disjoint session groups from the existing fixed query. Production and missing/nonproduction landings remain separate. Direct and OneLink overlap; use the existing union column. QA clicks are separate. Rates use summed counts, never mean row rates. Not GA4 UI parity or installs/revenue. Missing counts remain null.',
    detail:'Use growth-status --full or private data/connections.json for landing/source/medium rows and source windows.'};
}

export function compactGrowth(o, {stateRoot,now=new Date()}={}) {
  const connections = o.growth.connections ?? {};
  const asc = connections.app_store_connect;
  return { search: o.growth.search, aio: o.growth.aio, bing:o.growth.bing, decision_trace:o.growth.decision_trace, measurements:o.growth.measurements, mentions:compactMentions(o.growth.mentions),
    connections: Object.fromEntries(Object.entries(connections).filter(([,v]) => v?.status).map(([k,v]) => [k, { status: v.status,
      observed_at: v.observed_at ?? v.collection?.verified_at ?? v.collection?.observed_at ?? null,
      ...(v.daily_collection ? {daily_collection:v.daily_collection} : {}),
      window: v.window ?? null, evidence: v.evidence ?? null, reason: v.reason ?? null }])),
    acquisition: connections.appsflyer ? { population: connections.appsflyer.population,
      metrics: connections.appsflyer.quality?.additive_metrics, caveats: connections.appsflyer.quality?.notes } : null,
    ga4: summarizeGa4(connections.ga4?.reports),
    site_acquisition: stateRoot ? currentSiteAcquisition({stateRoot,now}) : siteAcquisition(connections,o.growth.cta_measurement),
    cta_measurement: compactCtaMeasurement(o.growth.cta_measurement),
    revenue: asc?.revenue ? Object.fromEntries(Object.entries(asc.revenue.granularities).map(([k,v]) => [k,
      { current: v.current ? { from: v.current.from, to: v.current.to, state: v.current.state, totals: v.current.totals } : null,
        previous: v.previous ? { from: v.previous.from, to: v.previous.to, state: v.previous.state, totals: v.previous.totals } : null }])) : null,
    followup_daily_inputs: o.growth.followups?.daily_inputs ?? null,
    experiments: o.growth.experiments?.filter(e => e.status === 'RUNNING' || e.due).map(e=>({id:e.id,status:e.status,legacy_status:e.legacy_status,decision:e.decision,due:e.due,evaluation_date:e.evaluation_date,primary_kpi:e.primary_kpi,affected_area:e.affected_area})),
    top_opportunities: opportunities(o).slice(0, 5), pipeline_failures: o.failures,
    private_detail: 'data/connections.json and growth-status.json in the private company-os directory' };
}

export function saveReview(o, { stateRoot, cadence = 'daily', now = new Date() }) {
  const dir = privateState(path.join(stateRoot, 'reviews'));
  const key = cadenceKey(cadence, now), file = path.join(dir, cadence + '-' + key + '.json');
  const baseline = JSON.parse(fs.readFileSync(path.join(stateRoot, 'metrics-baseline.json')));
  const comparison = compareMetrics(baseline, o.formal_metrics);
  const progress = o.execution_progress ?? null;
  const payload = { growth: compactGrowth(o,{stateRoot,now}), comparison, execution_progress: progress, human_touches: o.human_touches,
    execution_inputs: o.execution_inputs ?? null,
    workflow_evidence: o.workflow_evidence ?? null,
    native_resource_usage:nativeResourceStatus({stateRoot,now}),
    failures: o.automation.failures.map(reportFailure), failure_summary:failureReportingSummary(o.automation.failures),
    discovery_gaps: o.automation.discovery_gaps, next: opportunities(o)[0] ?? null };
  // Timestamps do not make unchanged evidence a new notification.
  const aio = structuredClone(payload.growth.aio);
  if (aio?.decision_input) delete aio.decision_input.checked_at;
  const material = { metrics: comparison.metrics, execution_progress: progress, failure_ids: payload.failures.map(j => [j.id,j.health.state]),
    execution_inputs: executionInputMaterial(payload.execution_inputs),
    workflow_evidence: workflowMaterial(payload.workflow_evidence),
    native_resource_health:payload.native_resource_usage.status,
    diagnosis_dispositions:payload.failures.map(j=>[j.id,j.current_assessment?.state,j.current_assessment?.needs_diagnosis,j.current_assessment?.decision_id]),
    diagnostic_causes:payload.failures.map(j=>[j.id,cronDiagnosticMaterial(j.diagnostic_input)]),
    failure_execution_context:payload.failures.map(j=>[j.id,j.reporting_context.execution_state,j.reporting_context.category]),
    github_startup_holds:payload.failure_summary.github_startup_holds.map(h=>[h.id,h.run_id,h.attempt]),
    next: payload.next?.id, search: payload.growth.search, aio, bing:payload.growth.bing,
    cta_measurement: payload.growth.cta_measurement,
    site_acquisition: acquisitionMaterial(payload.growth.site_acquisition),
    decision_trace: payload.growth.decision_trace,
    measurements: payload.growth.measurements,
    followup_daily_inputs: payload.growth.followup_daily_inputs?.checks ?? null,
    mentions:payload.growth.mentions?{status:payload.growth.mentions.status,sha256:payload.growth.mentions.evidence?.sha256,decisions:payload.growth.mentions.decisions}:null,
    experiments: payload.growth.experiments?.map(e => [e.id,e.status,e.decision,e.due]),
    connections: Object.entries(payload.growth.connections).map(([k,v]) => [k,v.status,v.window]) };
  const watch = payload.growth.mentions?.review_progress;
  const fingerprint = digest(material);
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null;
  const changed = previous?.fingerprint !== fingerprint;
  const lines = [`# ${cadence} Growth + Autonomy Review — ${key}`, '',
    'Private operating report. Source periods and populations remain separate.', '',
    '| Metric | Baseline | Current | Delta |', '|---|---:|---:|---:|'];
  for (const m of comparison.metrics) lines.push(`| ${m.id} | ${value(m,m.previous)} | ${value(m,m.current)} | ${m.comparable ? value(m,m.delta) : 'not comparable'} |`);
  if (progress) {
    const bound = progress.classified_pre_dispatch_bound;
    const overall = progress.overall_automation;
    if (overall) {
      const before = overall.classified_pre_dispatch_bound;
      lines.push('', '## Overall automation including unstarted tasks', '',
        `AI executes ${overall.numerator} of ${overall.denominator} defined tasks. Completing all of them requires ${overall.remaining} more, including ${progress.not_started} unstarted tasks.`,
        `Before dispatch, the conditional projection is ${before.numerator}/${before.denominator}. Every eligible start already counts in this denominator.`);
    }
    lines.push('', '## AI execution across active tasks', '',
      `Inventory: ${progress.numerator}/${progress.denominator}. Active transfers still required for 100%: ${progress.active_remaining}. Of these, ${progress.active_outside_reachable} are outside the current reachable classification.`,
      `Conditional ceiling before dispatch: ${bound.numerator}/${bound.denominator}, assuming ${bound.transfers} transfers and ${bound.starts} starts. This projection grants no credit or permission.`,
      `Unstarted tasks remain separate: ${progress.not_started}. See execution_progress.active and execution_progress.unstarted in the private audit for each blocker.`);
    const handover = progress.pre_dispatch_with_handover;
    if (handover) lines.push(
      `If every owner decision were also delegated and executed, the pre-dispatch projection would be ${handover.numerator}/${handover.denominator}. It assumes ${handover.transfers} transfers and ${handover.starts} starts in total. Dispatch cannot satisfy its own prerequisite.`);
  }
  lines.push(...executionInputReport(payload.execution_inputs));
  lines.push(...workflowReport(payload.workflow_evidence));
  lines.push('', 'Human work transferred on the fixed baseline cohort: ' + comparison.existing_human_tasks_transferred.length,
    'Recorded manual starts: ' + o.human_touches.manual_starts + '; unobserved historical handoffs remain unknown.', '',
    '## Growth inputs', '', ...Object.entries(payload.growth.connections).map(([k,v]) => `- ${k}: ${v.status}; ${v.window ? v.window.start + '..' + v.window.end : 'see source period'}; ${v.reason ?? v.evidence ?? 'unknown evidence'}`), '',
    '## Decision and follow-up', '',
    ...(payload.growth.followup_daily_inputs ? [
      `Retained SEO Daily inputs matched ${payload.growth.followup_daily_inputs.matched_reviews} of ${payload.growth.followup_daily_inputs.due} due reviews across ${payload.growth.followup_daily_inputs.windows} registered windows. Inspect sample size, scope and overlapping changes before deciding.`
    ] : []),
    `CTA measurement: ${payload.growth.cta_measurement?.status ?? 'unavailable'}. Retained landing-session observations can prepare a future baseline only after scope/quality review; they cannot repair historical CTA/QR baselines or prove installs.`, '',
    `Mention watch: ${payload.growth.mentions?.status ?? 'unavailable'}; ${payload.growth.mentions?.evidence?.date ?? 'no admitted source'}. Search snippets are not confirmed absence; inspect linked source evidence before selecting an action.`, '',
    ...(watch ? [
      `Of ${watch.query_urls} query and URL pairs, ${watch.resolved} are resolved, ${watch.awaiting_source_review} need source review and ${watch.awaiting_owned_page} await an owned page decision.`,
      `Reviewed sources include ${watch.sources_by_method.http_html} HTML, ${watch.sources_by_method.http_markdown} Markdown and ${watch.sources_by_method.browser_visible_text} browser observations. Resolving a review does not establish publication or business impact.`, '',
    ] : []),
    payload.next ? `Next candidate: ${payload.next.title}. Growth ${payload.next.growth_opportunity_score.toFixed(1)} / Autonomy opportunity ${payload.next.autonomy_opportunity_score.toFixed(1)}. Native owner must apply existing selection/permission gates and execute the selected safe action in this run.` : 'No currently evidenced executable candidate.',
    'A report is not action completion. Read latest-run.json for EXECUTE / VERIFY and proof.',
    `Decision continuity: ${(payload.growth.decision_trace?.runs??[]).filter(r=>r.state==='verified').length} recorded verified traces; ${(payload.growth.decision_trace?.runs??[]).filter(r=>r.state!=='verified').length} deliveries without valid prospective trace. Original shipments and formal metrics are unchanged.`, '',
    ...((payload.growth.experiments ?? []).filter(e => e.due).map(e => `- Due: ${e.id}; existing evidence and maturity gates apply. Missing evidence remains INCONCLUSIVE.`)), '',
    '## Reliability and cost', '',
    ...(payload.failure_summary.github_startup_holds.length ? [
      `GitHub reported an account billing or spending limit hold before runner startup on ${payload.failure_summary.github_startup_holds.length} scheduled jobs. Check the original run and account status. Do not retry these as code failures or infer a particular payment issue.`
    ] : []),
    `${payload.failures.length} retained failure states: ${payload.failure_summary.counts.active_diagnosis_required} active diagnosis candidates; ${payload.failure_summary.counts.active_current_disposition} with current dispositions; ${payload.failure_summary.counts.disabled_history} disabled-owner history; ${payload.failure_summary.counts.paused_or_ended_history} paused/ended history; ${payload.failure_summary.counts.event_or_manual_history} event/manual history; ${payload.failure_summary.counts.registered_owner_needs_verification} registered owners needing execution verification; ${payload.failure_summary.counts.unverified_execution_state} with unverified execution state. See audit.json for each original failure and its current evidence.`,
    'These categories do not erase failures, prove recovery or authorize retries, reactivation or publication. Formal metrics retain their original definitions and records.',
    ...payload.failures.filter(j=>j.diagnostic_input).map(j=>`Current diagnostic input — ${j.id}: ${JSON.stringify(cronDiagnosticMaterial(j.diagnostic_input))}. Source receipt and original run identity are retained in the private JSON review.`),
    'API monetary cost and Codex monetary cost remain null unless observed. Analytics receipts retain actual billed bytes and a 2 GiB per-run cap. Model budget, one-action gate and 90-minute limit remain unchanged.', '',
    '## Human blockers', '', ...payload.discovery_gaps.map(b => `- ${b.id}: ${b.reason}`));
  if (cadence === 'monthly') lines.push('', '## 30 / 90 day strategy', '',
    'Compare only periods actually covered by the existing source. Ninety-day GA4/BigQuery history is currently insufficient; no invented historical totals or cross-source install/revenue attribution.',
    'Review channel contribution, activation/retention, data coverage, cost per verified output, repeated failure classes and H3–H5 handoffs. Use evidence in data/connections.json and audit.json to select the next action; pricing, release, consent and irreversible changes retain their own approval gates.');
  if(payload.growth.bing)lines.push(...bingReport(payload.growth.bing));
  lines.push(...acquisitionReport(payload.growth.site_acquisition));
  let legacy = '';
  if (cadence === 'weekly') legacy = execFileSync(process.execPath, ['growth/scripts/weekly-report.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 }) + '\n\n---\n\n';
  const markdown = path.join(dir, cadence + '-' + key + '.md');
  fs.writeFileSync(markdown, legacy + lines.join('\n') + '\n', { mode: 0o600 });
  const receipt = { schema_version: 1, cadence, cadence_key: key, observed_at: now.toISOString(), fingerprint,
    changed, notification: changed ? 'material_change' : 'quiet', markdown, ...payload };
  atomicJson(file, receipt);
  return { cadence, cadence_key: key, changed, notification: receipt.notification, markdown };
}
