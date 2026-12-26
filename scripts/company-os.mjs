#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_STATE, observe, auditObservation, persistRun } from '../growth/lib/company-loop.mjs';
import { compareMetrics } from '../growth/lib/company-metrics.mjs';
import { collectData,collectAsc,currentSiteAcquisition } from '../growth/lib/company-data.mjs';
import { collectAcquisitionHandoff,acquisitionHandoffStatus } from '../growth/lib/company-acquisition-handoff.mjs';
import { compactGrowth, saveReview } from '../growth/lib/company-review.mjs';
import { mentionReviewProgress } from '../growth/lib/company-mentions.mjs';
import { finishIntegration, finishExistingRun, bindExistingRun } from '../growth/lib/company-proof.mjs';
import { followUp } from '../growth/lib/company-followup.mjs';
import { inspectGrowthFollowups, registerGrowthFollowup, evaluateGrowthFollowup } from '../growth/lib/company-growth-followup.mjs';
import { recordCommand, recordHumanTouch, observabilityStatus } from '../growth/lib/company-observability.mjs';
import {registerGoalFollowup,goalWake,acknowledgeGoalWake} from '../growth/lib/company-goal-followup.mjs';
import {recordMentionReview,recordMentionResolution} from '../growth/lib/company-mention-decisions.mjs';
import {companyCtaMeasurement,recordCtaDiagnosis} from '../growth/lib/company-cta-measurement.mjs';
import {recordAutomationDiagnosis} from '../growth/lib/company-automation-diagnoses.mjs';
import {reportFailure,failureReportingSummary} from '../growth/lib/company-automation-health.mjs';
import {recordAppleAdsObservation} from '../growth/lib/company-connection-observations.mjs';
import {prepareCompanyDecision,decisionTraceStatus} from '../growth/lib/company-decision.mjs';
import {prepareExperimentEvaluation,executeExperimentEvaluation,finishExperimentEvaluation} from '../growth/lib/company-evaluation.mjs';
import {prepareMeasurement,registerMeasurement,measurementComparison,evaluateMeasurement,measurementStatus} from '../growth/lib/company-measurement.mjs';

const args = process.argv.slice(2);
const command = args[0] ?? 'autonomy-status';
const option = (name, fallback) => { const i = args.indexOf('--' + name); return i < 0 ? fallback : args[i + 1]; };
const stateRoot = option('state-root', DEFAULT_STATE);
const startedAt=new Date().toISOString(), started=performance.now();
let result;
let failed=false;
try {
if(command==='record-apple-ads-observation') {
  result=recordAppleAdsObservation({stateRoot,evidenceFile:option('evidence')});
} else if(command==='prepare-measurement') {
  result=prepareMeasurement({stateRoot,evidenceFile:option('evidence')});
} else if(command==='register-measurement') {
  result=await registerMeasurement({stateRoot,id:option('run')});
} else if(command==='measurement-comparison') {
  result=measurementComparison({stateRoot,id:option('experiment')});
} else if(command==='evaluate-measurement') {
  result=await evaluateMeasurement({stateRoot,id:option('experiment'),evidenceFile:option('evidence')});
} else if(command==='measurement-status') {
  result=measurementStatus({stateRoot});
} else if(command==='prepare-decision') {
  result=prepareCompanyDecision({stateRoot,id:option('run'),evidenceFile:option('evidence')});
} else if(command==='prepare-evaluation') {
  result=prepareExperimentEvaluation({stateRoot,id:option('run'),evidenceFile:option('evidence')});
} else if(command==='execute-evaluation') {
  result=await executeExperimentEvaluation({stateRoot,id:option('run')});
} else if(command==='decision-trace') {
  result=decisionTraceStatus({stateRoot});
} else if(command==='record-automation-diagnosis') {
  result=recordAutomationDiagnosis({stateRoot,evidenceFile:option('evidence')});
} else if(command==='cta-measurement') {
  result=companyCtaMeasurement({stateRoot});
} else if(command==='record-cta-diagnosis') {
  result=recordCtaDiagnosis({stateRoot,evidenceFile:option('evidence')});
} else if(command==='record-mention-review') {
  result=recordMentionReview({stateRoot,reviewFile:option('evidence')});
} else if(command==='resolve-mention-review') {
  result=await recordMentionResolution({stateRoot,resolutionFile:option('evidence')});
} else if (command === 'follow-up') {
  result={failures:[]};
  try { Object.assign(result, followUp({stateRoot})); }
  catch { result.operational=null; result.failures.push({source:'operational_followup',state:'unavailable',reason:'read_or_validation_failed'}); }
  try { result.growth=inspectGrowthFollowups({stateRoot}); }
  catch { result.growth=null; result.failures.push({source:'growth_followup',state:'unavailable',reason:'read_or_validation_failed'}); }
  try {result.measurements=measurementStatus({stateRoot});}
  catch {result.measurements=null;result.failures.push({source:'growth_measurements',state:'unavailable',reason:'read_or_validation_failed'});}
  try { result.goal_wake=goalWake({stateRoot});
    if(result.goal_wake.failures?.length)result.failures.push({source:'goal_followup',state:'unavailable',reason:'native_evidence_unverified'});
  }
  catch { result.goal_wake=null; result.failures.push({source:'goal_followup',state:'unavailable',reason:'read_or_validation_failed'}); }
} else if(command==='register-goal-followup') {
  result=registerGoalFollowup({stateRoot,experimentId:option('experiment')});
} else if(command==='goal-wake') {
  result=goalWake({stateRoot,reserve:args.includes('--reserve')});
} else if(command==='acknowledge-goal-wake') {
  result=acknowledgeGoalWake({stateRoot,eventId:option('event')});
} else if (command === 'register-growth-followup') {
  result=registerGrowthFollowup({stateRoot, experimentId:option('experiment'), evaluationDate:option('evaluate'),
    postStart:option('post-start'), postEnd:option('post-end'), rationale:option('rationale')});
} else if (command === 'evaluate-growth-followup') {
  result=evaluateGrowthFollowup({stateRoot, id:option('id'), snapshotDirectory:option('snapshot-directory'), dailyRun:option('daily-run'),
    decision:option('decision'), rationale:option('rationale')});
} else if (command === 'observability-status') {
  result=observabilityStatus({stateRoot});
} else if (command === 'record-human-touch') {
  result=recordHumanTouch({stateRoot,eventId:option('event'),runId:option('run'),stage:option('stage'),kind:option('kind'),evidenceFile:option('evidence'),occurredAt:option('occurred-at')});
} else if (command === 'bind') {
  result = await bindExistingRun({stateRoot,id:option('run'),autopilotRunId:option('autopilot-run')});
} else if (command === 'finish') {
  const evidenceFile=option('evidence');
  const kind=JSON.parse(fs.readFileSync(evidenceFile)).kind;
  const finish=kind==='autopilot_run'?finishExistingRun:
    kind==='experiment_evaluation'?finishExperimentEvaluation:finishIntegration;
  result = await finish({ stateRoot, id: option('run'), evidenceFile });
} else if (command === 'collect') {
  result = await collectData({ stateRoot, analytics: args.includes('--analytics') });
} else if (command === 'acquisition-ingest') {
  // On-demand ingest of acquisition-daily.yml artifacts (GitHub reads only, no dispatch).
  result = await collectData({ stateRoot, operations: [
    ['acquisition_actions_handoff', () => collectAcquisitionHandoff({ stateRoot })],
    ['asc', () => collectAsc({ stateRoot })],
  ] });
  result = { ...result, collection_owner: acquisitionHandoffStatus({ stateRoot }) };
} else if (command === 'acquisition-status') {
  result={...currentSiteAcquisition({stateRoot}),collection_owner:acquisitionHandoffStatus({stateRoot})};
} else if (['run', 'autonomy-lift', 'growth-autopilot'].includes(command)) {
  result = persistRun({ stateRoot, cadence: option('cadence', 'daily'), origin: option('origin', 'manual') });
} else {
  const o = observe({ stateRoot });
  if (command === 'autonomy-status') {
    const baseline = path.join(stateRoot, 'metrics-baseline.json');
    result = { metrics: o.formal_metrics?.metrics, execution_progress: o.execution_progress,
      execution_inputs: o.execution_inputs,
      workflow_evidence: o.workflow_evidence,
      mention_review_progress: mentionReviewProgress(o.growth.mentions),
      comparison: fs.existsSync(baseline) && o.formal_metrics ? compareMetrics(JSON.parse(fs.readFileSync(baseline)), o.formal_metrics) : null,
      human_touches: o.human_touches, active_failures: o.automation.failures.map(reportFailure),
      active_failures_scope:'Legacy field retains all observed failure states, including disabled and event/manual history. Use reporting_context and failure_summary for current diagnosis; no rows are hidden.',
      failure_summary:failureReportingSummary(o.automation.failures),
      stage_observability:observabilityStatus({stateRoot}), source_failures: o.failures };
  } else if (['autonomy-audit', 'growth-audit'].includes(command)) result = auditObservation(o);
  else if (command === 'review') result = saveReview(o, { stateRoot, cadence: option('cadence', 'daily') });
  else if (command === 'growth-status') result = args.includes('--full') ? { ...o.growth, site_acquisition:currentSiteAcquisition({stateRoot}), pipeline_health: o.automation, source_failures: o.failures } : compactGrowth(o,{stateRoot});
  else if (command === 'content-gap') result = o.growth.content_gaps;
  else if (command === 'aio-audit') result = o.growth.aio;
  else throw new Error('Unknown company command');
}
} catch(error) { failed=true;throw error; }
finally {
  try { recordCommand({stateRoot,command,startedAt,durationMs:performance.now()-started,result,failed}); }
  catch { console.error('Company command observation could not be saved; command result is retained.'); }
}
console.log(JSON.stringify(result, null, 2));
