import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {atomicJson,privateState,opportunities,auditObservation} from './company-loop.mjs';
import {currentCronEvidence,currentAutomationAssessment,failureReportingContext,failureReportingSummary,reportFailure} from './company-automation-health.mjs';
import {recordAutomationDiagnosis} from './company-automation-diagnoses.mjs';
import {formalMetrics} from './company-metrics.mjs';
import {saveReview} from './company-review.mjs';
import {currentCronDiagnosticInput,cronDiagnosticMaterial} from './company-cron-diagnostics.mjs';

test('failure reporting preserves all history and distinguishes execution without changing selector eligibility',()=>{
  const states=['observed','observed','disabled','event_or_manual',undefined,'unexpected','PAUSED','ended','scheduled','enabled','ACTIVE','loaded','declared_unobserved'];
  const jobs=states.map((execution_state,i)=>({id:'job-'+i,name:'Job '+i,execution_state,
    health:{state:'FAILED'},current_assessment:{needs_diagnosis:i!==1,state:i===1?'reviewed_no_safe_action':'diagnosis_required'}}));
  const before=structuredClone(jobs),summary=failureReportingSummary(jobs);
  assert.equal(summary.retained_failure_states,13);
  assert.deepEqual(summary.counts,{active_diagnosis_required:1,active_current_disposition:1,disabled_history:1,paused_or_ended_history:2,event_or_manual_history:1,registered_owner_needs_verification:5,unverified_execution_state:2});
  const observation={growth:{},automation:{failures:jobs,discovery_gaps:[]},failures:[]};
  assert.deepEqual(opportunities(observation).map(c=>c.id),['diagnose:job-0']);
  const audit=auditObservation(observation);assert.equal(audit.unreliable_automations.length,13);
  for(const [i,row] of audit.unreliable_automations.entries()){
    assert.equal(row.state,'FAILED');assert.deepEqual(row.current_assessment,jobs[i].current_assessment);
    assert.equal(row.reporting_context.existing_selector_diagnosis_candidate,i===0);
  }
  assert.match(failureReportingContext(jobs[2]).interpretation,/Do not reactivate/);
  assert.match(failureReportingContext(jobs[3]).interpretation,/no automatic redispatch/);
  assert.match(failureReportingContext(jobs[4]).interpretation,/not a healthy or resolved/);
  assert.match(failureReportingContext(jobs[6]).interpretation,/Do not resume/);
  assert.match(failureReportingContext(jobs[8]).interpretation,/not healthy or resolved/);
  assert.deepEqual(jobs.map(reportFailure).map(j=>j.id),jobs.map(j=>j.id));
  assert.deepEqual(jobs,before);
});

test('existing reviews retain failures and notify an execution-state change even when health and next action stay the same',t=>{
  const stateRoot=fs.mkdtempSync(path.join(os.tmpdir(),'company-failure-report-'));fs.chmodSync(stateRoot,0o700);
  t.after(()=>fs.rmSync(stateRoot,{recursive:true,force:true}));
  const metrics=formalMetrics({now});atomicJson(path.join(stateRoot,'metrics-baseline.json'),metrics);
  const jobs=[{id:'active',name:'Active',execution_state:'observed',health:{state:'FAILED'},current_assessment:{needs_diagnosis:true}},
    {id:'old-event',name:'Old event',execution_state:'event_or_manual',health:{state:'FAILED'},current_assessment:{needs_diagnosis:true}}];
  const observation={growth:{experiments:[]},formal_metrics:metrics,human_touches:{manual_starts:0},failures:[],automation:{failures:jobs,discovery_gaps:[]}};
  const review=()=>saveReview(observation,{stateRoot,now});
  const first=review();assert.equal(first.notification,'material_change');assert.equal(review().notification,'quiet');
  const saved=()=>JSON.parse(fs.readFileSync(first.markdown.replace(/\.md$/,'.json')));
  const prior=saved();jobs[1].execution_state='disabled';assert.equal(review().notification,'material_change');
  const current=saved();assert.equal(current.next.id,prior.next.id);assert.deepEqual(current.failures.map(j=>j.health),prior.failures.map(j=>j.health));
  assert.equal(current.failures.length,2);assert.equal(current.failure_summary.counts.disabled_history,1);
  assert.match(fs.readFileSync(first.markdown,'utf8'),/2 retained failure states: 1 active diagnosis candidates/);
  assert.equal(review().notification,'quiet');assert.deepEqual(current.comparison,prior.comparison);
});

const now=new Date('2026-09-14T07:00:00Z');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function fixture(t) {
  const stateRoot=fs.mkdtempSync(path.join(os.tmpdir(),'company-current-health-'));fs.chmodSync(stateRoot,0o700);
  t.after(()=>fs.rmSync(stateRoot,{recursive:true,force:true}));
  privateState(path.join(stateRoot,'discovery'));
  const row={job_name:'service_notice_monitor',cron_expression:'0 * * * *',runs:21,failures:1,runs_with_output:0,
    last_failure:Date.parse('2026-09-13T10:00:49Z'),last_run:Date.parse('2026-09-14T06:00:02Z'),
    last_no_error:Date.parse('2026-09-14T06:00:03Z'),latest_finished:Date.parse('2026-09-14T06:00:03Z'),
    latest_errors:0,latest_thrown:0,latest_eligible:0,latest_sent:0,latest_reason:'service_notice_inactive'};
  const rawFile=path.join(stateRoot,'discovery/cloudflare-cron-health.json'),metaFile=path.join(stateRoot,'discovery/cloudflare-cron-health-meta.json');
  const job={id:'cloudflare:simplememo-api:service_notice_monitor',name:row.job_name,owner:'existing monitor',execution_state:'observed',
    last_failure:{at:new Date(row.last_failure).toISOString()},health:{state:'errors_observed',runs_30d:21,failures_30d:1},history_scope:'30 days'};
  const save=(meta=undefined)=>{
    atomicJson(rawFile,[{success:true,results:[row],meta}]);const raw_sha256=hash(fs.readFileSync(rawFile));
    const observed_at='2026-09-14T06:59:00Z';
    atomicJson(metaFile,{current_run_evidence_version:1,profile:'observe',method:'fixed aggregate SELECT',scope_days:30,raw_sha256,observed_at});
    job.current_observation={schema_version:1,source:'discovery/cloudflare-cron-health.json',raw_sha256,observed_at,
      latest_failure_ms:row.last_failure,latest_no_error_ms:row.last_no_error,
      latest_results:[{cron_expression:row.cron_expression,started_at_ms:row.last_run,finished_at_ms:row.latest_finished,
        errors:row.latest_errors,thrown:row.latest_thrown,eligible:row.latest_eligible,sent:row.latest_sent,reason:row.latest_reason}]};
    job.last_failure.at=new Date(row.last_failure).toISOString();
  };
  save();return {stateRoot,row,job,rawFile,metaFile,save,assess:()=>currentAutomationAssessment(job,now,stateRoot)};
}

function reviewedVfu(t) {
  const f=fixture(t);f.row.job_name='vfu_regular';f.row.latest_reason='daily_cap_reached';
  f.job.id='cloudflare:simplememo-api:vfu_regular';f.job.name='vfu_regular';f.save();
  const file=name=>path.join(f.stateRoot,name),source=file('sanitized-source.json'),investigation=file('investigation.json'),evidence=file('review.json');
  atomicJson(source,{findings:'Example provider rejects a test domain; no replay performed.'});
  const p={schema_version:1,job_id:f.job.id,failure_finished_at_ms:f.row.last_failure,checked_at:'2026-09-14T06:57:00Z',
    findings:['The retained failure has been inspected; no safe replay or repair is justified.'],
    sources:[{path:'sanitized-source.json',sha256:hash(fs.readFileSync(source))}],no_send_or_cron_trigger:true,disposition:'no_safe_action'};
  atomicJson(investigation,p);
  const r={schema_version:1,job_id:f.job.id,failure_finished_at_ms:f.row.last_failure,reviewed_at:'2026-09-14T06:58:00Z',
    review_after:'2026-09-14T07:30:00Z',decision:'reviewed_no_safe_action',rationale:'The existing owner is retained; no safe immediate repair is justified by these findings.',
    next_condition:'Inspect a new failure, changed owner result, invalid evidence or expiration of this review.',
    investigation:{path:'investigation.json',sha256:hash(fs.readFileSync(investigation))}};
  atomicJson(evidence,r);
  const history={schema_version:1,reviews:[{id:f.job.id,classification:'existing_residual_outcomes',evidence:['old.json'],observed_result:{errors:6}},
    {id:'unrelated',classification:'permission_limit'}]};
  atomicJson(file('failure-classifications.json'),history);atomicJson(file('automation-registry.json'),{jobs:[f.job]});
  return {...f,r,p,source,investigation,evidence,history,file,
    record:()=>recordAutomationDiagnosis({stateRoot:f.stateRoot,evidenceFile:evidence,now}),
    editReview:patch=>{Object.assign(r,patch);atomicJson(evidence,r);}};
}

test('exact investigated VFU failure no longer monopolizes selection, while history and other opportunities remain intact',t=>{
  const f=reviewedVfu(t),before=JSON.stringify(f.job);assert(f.assess().needs_diagnosis);
  const first=f.record();assert.equal(first.status,'recorded');assert.equal(f.record().status,'already_recorded');
  const assessment=f.assess();assert.equal(assessment.state,'reviewed_no_safe_action');assert.equal(assessment.needs_diagnosis,false);
  const stored=JSON.parse(fs.readFileSync(f.file('failure-classifications.json')));
  const {decisions,...kept}=stored.reviews[0];assert.deepEqual(kept,f.history.reviews[0]);assert.deepEqual(stored.reviews[1],f.history.reviews[1]);
  assert.equal(decisions.length,1);assert.equal(JSON.stringify(f.job),before);
  const other={...f.job,id:'other-owner'},o={observed_at:now.toISOString(),automation:{failures:[f.job,other],discovery_gaps:[]},growth:{},failures:[]};
  const original=opportunities(o);f.job.current_assessment=assessment;
  assert.deepEqual(opportunities(o),original.filter(c=>c.id!=='diagnose:'+f.job.id));
  assert.equal(auditObservation(o).unreliable_automations.length,2);
  assert.equal(fs.statSync(f.file('failure-classifications.json')).mode&0o777,0o600);
});

test('new failures, expiry, failing, active or unknown owner outcomes reopen reviewed VFU diagnosis',t=>{
  const f=reviewedVfu(t);f.record();const original=structuredClone(f.row);
  for(const patch of [{last_failure:f.row.last_failure+1},{latest_errors:1},{latest_errors:null},{latest_thrown:1},
    {latest_eligible:1},{latest_sent:1},{latest_reason:'no_eligible'},{latest_reason:null},{cron_expression:'*/30 * * * *'},
    {latest_finished:null},{last_no_error:f.row.last_no_error-1}]) {
    Object.assign(f.row,original,patch);f.save();assert(f.assess().needs_diagnosis,JSON.stringify(patch));
  }
  Object.assign(f.row,original);f.save();
  assert(currentAutomationAssessment(f.job,new Date('2026-09-14T07:30:00Z'),f.stateRoot).needs_diagnosis);
  assert.equal(currentAutomationAssessment({...f.job,id:'other-owner'},now,f.stateRoot).needs_diagnosis,true);
});

test('diagnosis cannot be forged by cached flags, altered investigation, nonprivate evidence or stale receipts',t=>{
  const f=reviewedVfu(t);f.record();
  fs.appendFileSync(f.source,'\n');assert(f.assess().needs_diagnosis);
  atomicJson(f.source,{findings:'Example provider rejects a test domain; no replay performed.'});assert.equal(f.assess().needs_diagnosis,false);
  fs.chmodSync(f.source,0o644);assert(f.assess().needs_diagnosis);fs.chmodSync(f.source,0o600);
  f.job.health.failures_30d=0;assert(f.assess().needs_diagnosis);f.job.health.failures_30d=1;
  const file=f.file('failure-classifications.json'),d=JSON.parse(fs.readFileSync(file));
  d.reviews[0].decisions[0].review.rationale='Forged extension of the old diagnosis to hide a new issue.';atomicJson(file,d);assert(f.assess().needs_diagnosis);
});

test('writer requires a current investigation, preserves immutable decisions and bounds the review period',t=>{
  const f=reviewedVfu(t),original=structuredClone(f.r);
  for(const patch of [{decision:'recovered'},{job_id:'other-owner'},{failure_finished_at_ms:1},{rationale:'ok'},
    {reviewed_at:'2026-09-14T07:01:00Z'},{reviewed_at:'2026-09-14T06:56:00Z'},
    {review_after:'2026-09-15T07:00:00Z'},{review_after:'2026-09-14T06:59:00Z'}]) {
    f.editReview({...original,...patch});assert.throws(f.record,undefined,JSON.stringify(patch));
  }
  f.editReview(original);f.record();f.editReview({review_after:'2026-09-14T08:00:00Z'});assert.throws(f.record,/overwritten|extended/);
  f.editReview(original);atomicJson(f.file('automation-registry.json'),{jobs:[]});assert.throws(f.record,/current job/);
});

test('a later actual investigation can append a renewal without erasing the expired decision',t=>{
  const f=reviewedVfu(t);f.record();
  f.p.checked_at='2026-09-14T07:31:00Z';atomicJson(f.investigation,f.p);
  f.editReview({reviewed_at:'2026-09-14T07:32:00Z',review_after:'2026-09-14T08:00:00Z',
    investigation:{path:'investigation.json',sha256:hash(fs.readFileSync(f.investigation))}});
  // A renewal uses separate evidence files; never overwrite the first proof.
  atomicJson(f.file('renewal.json'),f.p);
  f.editReview({investigation:{path:'renewal.json',sha256:hash(fs.readFileSync(f.file('renewal.json')))}});
  f.p.checked_at='2026-09-14T06:57:00Z';atomicJson(f.investigation,f.p);
  const later=new Date('2026-09-14T07:33:00Z');
  assert.equal(recordAutomationDiagnosis({stateRoot:f.stateRoot,evidenceFile:f.evidence,now:later}).status,'recorded');
  const saved=JSON.parse(fs.readFileSync(f.file('failure-classifications.json')));assert.equal(saved.reviews[0].decisions.length,2);
  assert.equal(currentAutomationAssessment(f.job,later,f.stateRoot).needs_diagnosis,false);
});

test('a new hash and review date cannot renew an old investigation in writes or readback',t=>{
  const f=reviewedVfu(t);f.record();
  atomicJson(f.file('old-investigation-reformatted.json'),{...f.p,note:'Formatting or supplementary text is not a new investigation.'});
  f.editReview({reviewed_at:'2026-09-14T07:32:00Z',review_after:'2026-09-14T08:00:00Z',
    investigation:{path:'old-investigation-reformatted.json',sha256:hash(fs.readFileSync(f.file('old-investigation-reformatted.json')))}});
  const later=new Date('2026-09-14T07:33:00Z');
  assert.throws(()=>recordAutomationDiagnosis({stateRoot:f.stateRoot,evidenceFile:f.evidence,now:later}),/new investigation/);
  const file=f.file('failure-classifications.json'),d=JSON.parse(fs.readFileSync(file));
  d.reviews[0].decisions.push({schema_version:1,id:hash(JSON.stringify([f.r.job_id,f.r.failure_finished_at_ms,f.r.investigation.sha256])),
    recorded_at:later.toISOString(),review_sha256:hash(JSON.stringify(f.r)),review:f.r});
  atomicJson(file,d);assert.equal(currentAutomationAssessment(f.job,later,f.stateRoot).needs_diagnosis,true);
});

test('fresh original inactive monitor removes repeat diagnosis, retaining historical failures and other priorities',t=>{
  const f=fixture(t),before=JSON.stringify(f.job),assessment=f.assess();
  assert.equal(assessment.state,'verified_inactive_monitor');assert.equal(assessment.needs_diagnosis,false);
  assert.equal(assessment.historical_failures_retained,1);assert.equal(JSON.stringify(f.job),before);
  const other={...f.job,id:'cloudflare:simplememo-api:vfu_regular',name:'vfu_regular'};
  const o={observed_at:now.toISOString(),automation:{failures:[f.job,other],discovery_gaps:[]},growth:{},failures:[]};
  const prior=opportunities(o),vfu=prior.find(c=>c.id.endsWith('vfu_regular'));
  f.job.current_assessment=assessment;
  const after=opportunities(o);assert.equal(after.length,1);assert.deepEqual(after[0],vfu);
  const audit=auditObservation(o);assert.equal(audit.unreliable_automations.length,2);
  assert.equal(audit.unreliable_automations[0].state,'errors_observed');assert.equal(f.job.health.failures_30d,1);
});

test('active, skipped, failing, unknown, stale, future or inconsistent results retain diagnosis',t=>{
  const f=fixture(t),original=structuredClone(f.row);
  for(const patch of [{latest_reason:'service_notice_active:example:r1',latest_eligible:1},
    {latest_reason:'daily_cap_reached'},{latest_reason:'service_notice_monitor_unavailable'},
    {latest_errors:1},{latest_errors:null},{latest_errors:false},{latest_thrown:1},
    {latest_eligible:null},{latest_sent:1},{cron_expression:'0 6 * * *'},
    {latest_finished:null},{latest_finished:Date.parse('2026-09-14T05:59:00Z')},
    {last_no_error:Date.parse('2026-09-14T05:59:00Z')},
    {last_failure:Date.parse('2026-09-14T06:00:03Z')},
    {latest_finished:Date.parse('2026-09-14T07:01:00Z'),last_no_error:Date.parse('2026-09-14T07:01:00Z')},
    {last_run:Date.parse('2026-09-14T04:00:00Z'),latest_finished:Date.parse('2026-09-14T04:00:01Z'),last_no_error:Date.parse('2026-09-14T04:00:01Z')}]) {
    Object.assign(f.row,original,patch);f.save();assert.equal(f.assess().needs_diagnosis,true,JSON.stringify(patch));
  }
  Object.assign(f.row,original);f.save();
  assert.equal(currentAutomationAssessment(f.job,new Date('2026-09-14T09:00:00Z'),f.stateRoot).needs_diagnosis,true);
  assert.equal(currentAutomationAssessment(f.job,new Date('2026-09-14T06:58:00Z'),f.stateRoot).needs_diagnosis,true);
  assert.equal(currentAutomationAssessment({...f.job,id:'cloudflare:simplememo-api:vfu_regular'},now,f.stateRoot).needs_diagnosis,true);
});

test('cached flags cannot hide changed source, bad provenance, unsafe files or forged projections',t=>{
  const f=fixture(t);
  f.job.current_observation.latest_results[0].errors=1;assert(f.assess().needs_diagnosis);f.save();
  for(const patch of [{profile:'worker-deploy'},{current_run_evidence_version:true},{raw_sha256:'a'.repeat(64)},
    {observed_at:'2026-09-14T06:58:00Z'},{scope_days:1}]) {
    atomicJson(f.metaFile,{...JSON.parse(fs.readFileSync(f.metaFile)),...patch});assert(f.assess().needs_diagnosis);f.save();
  }
  atomicJson(f.rawFile,[{success:true,results:[{...f.row,latest_errors:1}]}]);assert(f.assess().needs_diagnosis);f.save();
  fs.chmodSync(f.rawFile,0o644);assert(f.assess().needs_diagnosis);fs.chmodSync(f.rawFile,0o600);
  f.job.current_observation.latest_results=[null];assert(f.assess().needs_diagnosis);f.save();
  f.job.last_failure.at='2026-09-14T06:30:00Z';assert(f.assess().needs_diagnosis);f.save();
  fs.unlinkSync(f.metaFile);assert(f.assess().needs_diagnosis);
});

test('extended D1 query preserves every original aggregate and picks one exact latest result',()=>{
  execFileSync('python3',['-c',String.raw`
import importlib.util,sqlite3,time
spec=importlib.util.spec_from_file_location('discovery','scripts/company-discover.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
db=sqlite3.connect(':memory:');db.row_factory=sqlite3.Row
db.execute('CREATE TABLE cron_run_log(id INTEGER PRIMARY KEY,job_name TEXT,cron_expression TEXT,started_at INTEGER,finished_at INTEGER,eligible INTEGER,sent INTEGER,errors INTEGER,last_error TEXT,reason TEXT)')
n=int(time.time()*1000)
rows=[(1,'service_notice_monitor','0 * * * *',n-90000,n-89999,None,None,1,None,'service_notice_monitor_unavailable'),
 (2,'service_notice_monitor','0 * * * *',n-60000,n-59999,0,0,0,None,'service_notice_inactive'),
 (3,'vfu_regular','0 * * * *',n-90000,n-89999,1,0,0,'Error','failed'),
 (4,'vfu_regular','0 * * * *',n-60000,n-59999,None,None,None,None,'daily_cap_reached'),
 (5,'tie','cron',n-30000,n-29999,1,1,0,None,'first'),
 (6,'tie','cron',n-30000,n-29999,0,0,1,None,'second'),
 (7,'unfinished','cron',n-30000,None,None,None,None,None,None),
 (8,'old','cron',n-40*86400000,n-40*86400000+1,1,1,0,None,'old'),
 (9,'ops_alerts','cron',n-90000,n-89000,None,None,1,None,'earlier failure'),
 (10,'ops_alerts','cron',n-80000,n-79000,None,None,0,None,'earlier completion'),
 (11,'ops_alerts','cron',n-70000,n-69000,None,None,0,'failed','latest failure'),
 (12,'ops_alerts','cron',n-69000,n-68000,None,None,0,None,'at cutoff'),
 (13,'ops_alerts','cron',n-60000,n-59000,None,None,None,None,'unknown error count'),
 (14,'ops_alerts','cron',n-50000,None,None,None,None,None,'unfinished'),
 (15,'ops_alerts','cron',n-40000,n-39999,None,None,0,None,'completed')]
db.executemany('INSERT INTO cron_run_log VALUES(?,?,?,?,?,?,?,?,?,?)',rows)
db.execute('ALTER TABLE cron_run_log ADD COLUMN skipped INTEGER')
legacy='SELECT job_name,cron_expression,COUNT(*) AS runs,MAX(started_at) AS last_run,MAX(CASE WHEN COALESCE(errors,0)=0 AND last_error IS NULL THEN finished_at END) AS last_no_error,MAX(CASE WHEN errors>0 OR last_error IS NOT NULL THEN finished_at END) AS last_failure,SUM(CASE WHEN errors>0 OR last_error IS NOT NULL THEN 1 ELSE 0 END) AS failures,SUM(CASE WHEN sent>0 THEN 1 ELSE 0 END) AS runs_with_output FROM cron_run_log WHERE started_at >= (unixepoch()-2592000)*1000 GROUP BY job_name,cron_expression'
old=[dict(r) for r in db.execute(legacy)];new=[dict(r) for r in db.execute(m.CLOUDFLARE_HEALTH_SQL)]
assert [{k:r[k] for k in old[0]} for r in new]==old
by={r['job_name']:r for r in new}
assert by['service_notice_monitor']['failures']==1 and by['service_notice_monitor']['latest_reason']=='service_notice_inactive'
assert by['tie']['latest_reason']=='second' and by['tie']['latest_errors']==1
assert by['vfu_regular']['latest_errors'] is None and by['unfinished']['latest_finished'] is None
assert 'old' not in by
assert [by['ops_alerts'][k] for k in ['failures','later_runs','later_zero_errors','later_missing_errors']]==[2,3,1,1]
assert by['tie']['later_runs']==0 and by['unfinished']['later_runs']==0
`],{encoding:'utf8'});
});

test('original registry builder admits current evidence only with matching raw receipt metadata',t=>{
  const f=fixture(t);
  const build=()=>JSON.parse(execFileSync('python3',['-c',String.raw`
import importlib.util,json,sys
from pathlib import Path
s=importlib.util.spec_from_file_location('inventory','scripts/company-inventory.py')
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
r=m.build(Path(sys.argv[1])/'discovery')
print(json.dumps(next(j for j in r['jobs'] if j['id']=='cloudflare:simplememo-api:service_notice_monitor')))
`,f.stateRoot],{encoding:'utf8'}));
  const job=build();assert.equal(job.health.failures_30d,1);
  assert.equal(currentAutomationAssessment(job,now,f.stateRoot).needs_diagnosis,false);
  fs.appendFileSync(f.rawFile,'\n');assert.equal(build().current_observation,null);
  f.save();atomicJson(f.metaFile,[]);assert.equal(build().current_observation,null);
});

function diagnosticFixture(t) {
  const f=fixture(t);
  Object.assign(f.row,{job_name:'vfu_regular',last_failure:f.row.latest_finished,
    last_no_error:Date.parse('2026-09-14T05:00:03Z'),latest_errors:6,latest_eligible:6,
    latest_reason:'dispatch_errors:resend_failed=2,suppressed=3,token_lost=1;provider_failures:recipient_invalid=2'});
  Object.assign(f.job,{id:'cloudflare:simplememo-api:vfu_regular',name:'vfu_regular'});
  f.save();return {...f,diagnostic:()=>currentCronDiagnosticInput(f.job,now,f.stateRoot)};
}

test('current original VFU causes reach the existing decision input without changing failure or selection semantics',t=>{
  const f=diagnosticFixture(t),before=structuredClone(f.job),input=f.diagnostic();
  assert.equal(input.state,'verified_failure_causes');
  assert.deepEqual(input.dispatch_counts,{resend_failed:2,suppressed:3,token_lost:1});
  assert.deepEqual(input.provider_counts,{recipient_invalid:2});
  assert.equal(input.source.sha256,f.job.current_observation.raw_sha256);
  assert.equal(input.source.finished_at_ms,f.row.latest_finished);
  assert.deepEqual(f.job,before);
  const observation={growth:{},automation:{failures:[f.job],discovery_gaps:[]},failures:[]};
  const old=opportunities(observation)[0];
  f.job.diagnostic_input=input;
  const candidate=opportunities(observation)[0];
  for(const field of ['id','permission','executable','growth_opportunity_score','autonomy_opportunity_score','priority','scoring_version'])assert.equal(candidate[field],old[field]);
  assert(Number.isFinite(candidate.priority));assert.deepEqual(candidate.factors,old.factors);
  assert.deepEqual(candidate.evidence.at(-1),input);
  assert.deepEqual(candidate.evidence.slice(0,2),old.evidence);
  assert.deepEqual(reportFailure(f.job).health,before.health);
  assert.equal(reportFailure(f.job).reporting_context.existing_selector_diagnosis_candidate,true);
  assert.deepEqual(auditObservation(observation).unreliable_automations[0].diagnostic_input,input);
});

test('legacy provider omission remains unknown; other dispatch failures do not invent provider counts',t=>{
  const f=diagnosticFixture(t);
  f.row.latest_reason='dispatch_errors:resend_failed=2,suppressed=3,token_lost=1';f.save();
  assert.equal(f.diagnostic().provider_counts,null);assert.equal(f.diagnostic().provider_coverage,'not_reported');
  f.row.latest_reason='dispatch_errors:suppressed=3,token_lost=3';f.save();
  assert.deepEqual(f.diagnostic().provider_counts,{});assert.equal(f.diagnostic().provider_coverage,'not_applicable');
  f.row.latest_reason='dispatch_errors:unknown=6';f.save();
  assert.deepEqual(f.diagnostic().dispatch_counts,{unknown:6});
});

test('every current API provider class stays a fixed diagnostic class, including unclassified',t=>{
  const f=diagnosticFixture(t);
  for(const name of ['recipient_invalid','authentication','access_restricted','sender_invalid','request_invalid',
    'quota_exceeded','rate_limited','provider_error','security_restricted','unclassified']) {
    f.row.latest_reason='dispatch_errors:resend_failed=2,suppressed=3,token_lost=1;provider_failures:'+name+'=2';f.save();
    assert.deepEqual(f.diagnostic().provider_counts,{[name]:2});
  }
});

test('malformed, inconsistent or raw provider text never becomes a diagnostic decision input',t=>{
  const f=diagnosticFixture(t),prefix='dispatch_errors:resend_failed=2,suppressed=3,token_lost=1';
  for(const reason of [prefix+';provider_failures:recipient_invalid=1',prefix+';provider_failures:recipient_invalid=3',
    prefix+';provider_failures:recipient_invalid=2,recipient_invalid=2',prefix+';provider_failures:recipient_invalid=0',
    prefix+';provider_failures:recipient_invalid=-2',prefix+';provider_failures:recipient_invalid=2.0',
    prefix+';provider_failures:recipient_invalid=02',prefix+';provider_failures:recipient_invalid=2e0',
    prefix+';provider_failures:recipient_invalid=2,',prefix+';provider_failures:__proto__=2',
    prefix+';provider_failures:recipient_invalid=2;extra=1',prefix+';provider_failures:private@example.invalid=2',
    'dispatch_errors:resend_failed=1,suppressed=3,token_lost=1','dispatch_errors:suppressed=3,suppressed=3',
    'dispatch_errors:exception=9007199254740992','dispatch_errors:suppressed=3,exception=9007199254740991',
    'dispatch_errors:suppressed=6;provider_failures:recipient_invalid=2','dispatch_errors:',
    prefix+';','private@example.invalid '+prefix,'x'.repeat(2049)]) {
    f.row.latest_reason=reason;f.save();const output=f.diagnostic();
    assert.equal(output.state,'unavailable',reason);assert(!JSON.stringify(output).includes('private@example'));
    assert.equal(output.dispatch_counts,undefined);assert.equal(output.provider_counts,undefined);
  }
});

test('a changed raw receipt, stale observation, another runtime or inconsistent completed result stays unavailable',t=>{
  const f=diagnosticFixture(t),original=structuredClone(f.row);
  for(const patch of [{latest_errors:null},{latest_eligible:5},{latest_sent:1},{latest_thrown:1},
    {latest_errors:-1},{latest_errors:1.5},{cron_expression:'*/5 * * * *'},
    {last_failure:f.row.latest_finished-1},{last_no_error:f.row.latest_finished},{latest_finished:null}]) {
    Object.assign(f.row,original,patch);f.save();assert.equal(f.diagnostic().state,'unavailable',JSON.stringify(patch));
  }
  Object.assign(f.row,original);f.save();
  assert.equal(currentCronDiagnosticInput(f.job,new Date('2026-09-14T10:00:00Z'),f.stateRoot).state,'unavailable');
  fs.appendFileSync(f.rawFile,'\n');assert.equal(f.diagnostic().state,'unavailable');f.save();
  f.job.current_observation.latest_results[0].reason='dispatch_errors:unknown=6';assert.equal(f.diagnostic().state,'unavailable');
  assert.equal(currentCronDiagnosticInput({...f.job,id:'unrelated'},now,f.stateRoot),null);
});

test('an error-free owner result does not supply a recovery or erase historical failures',t=>{
  const f=diagnosticFixture(t);
  Object.assign(f.row,{latest_errors:0,latest_eligible:0,latest_reason:'daily_cap_reached',
    last_no_error:f.row.latest_finished,last_failure:f.row.last_run-1000});f.save();
  const input=f.diagnostic();assert.equal(input.state,'no_current_dispatch_failure');
  assert.equal(input.dispatch_counts,undefined);assert.equal(f.job.health.state,'errors_observed');
  assert.equal(f.job.health.failures_30d,1);assert.equal(f.assess().needs_diagnosis,true);
});

test('reviews notify changed failure causes while an equivalent new run remains quiet and failed',t=>{
  const f=diagnosticFixture(t),metrics=formalMetrics({now});
  atomicJson(path.join(f.stateRoot,'metrics-baseline.json'),metrics);
  const observation={growth:{experiments:[]},formal_metrics:metrics,human_touches:{manual_starts:0},failures:[],
    automation:{failures:[f.job],discovery_gaps:[]}};
  const review=()=>{f.job.diagnostic_input=f.diagnostic();return saveReview(observation,{stateRoot:f.stateRoot,now});};
  const first=review();assert.equal(first.notification,'material_change');assert.equal(review().notification,'quiet');
  const before=f.job.diagnostic_input;
  f.row.last_run+=1000;f.row.latest_finished+=1000;f.row.last_failure=f.row.latest_finished;f.save();
  assert.equal(review().notification,'quiet');assert.notEqual(f.job.diagnostic_input.source.sha256,before.source.sha256);
  assert.deepEqual(cronDiagnosticMaterial(f.job.diagnostic_input),cronDiagnosticMaterial(before));
  f.row.latest_reason=f.row.latest_reason.replace('recipient_invalid=2','authentication=2');f.save();
  assert.equal(review().notification,'material_change');assert.equal(review().notification,'quiet');
  const saved=JSON.parse(fs.readFileSync(first.markdown.replace(/\.md$/,'.json')));
  assert.equal(saved.failures.length,1);assert.equal(saved.failure_summary.counts.active_diagnosis_required,1);
  assert.equal(saved.failures[0].health.failures_30d,1);assert.equal(saved.failures[0].diagnostic_input.source.errors,6);
  assert.deepEqual(saved.next.evidence.at(-1).provider_counts,{authentication:2});
  assert.match(fs.readFileSync(first.markdown,'utf8'),/authentication/);
});

test('later-run counts describe history without changing diagnosis, delivery, or current-owner freshness',t=>{
  const f=fixture(t), meta={changed_db:false,rows_written:0};
  const collect=()=>currentCronDiagnosticInput(f.job,now,f.stateRoot);
  const asOf=new Date('2026-09-14T02:10:03Z').getTime();
  for(const name of ['daily_actions','ops_alerts','reminder_event_retention']) {
    Object.assign(f.job,{id:'cloudflare:simplememo-api:'+name,name});
    Object.assign(f.row,{job_name:name,cron_expression:name==='reminder_event_retention'?'30 22 * * *':'0 * * * *',
      latest_finished:asOf,last_run:asOf-1000,last_no_error:asOf,latest_reason:'private-example',
      latest_errors:name==='ops_alerts'?null:0,later_runs:12,later_zero_errors:4,later_missing_errors:7});
    f.save(meta);
    const record=collect();
    assert.equal(record.state,'post_failure_history');
    assert.equal(record.later_runs,12);assert.equal(record.finished_zero_errors,4);
    assert.equal(record.finished_missing_errors,7);assert.equal(record.incomplete_or_unclassified,1);
    assert.equal(record.source.last_failure_ms,f.row.last_failure);
    assert.equal(record.source.sha256,hash(fs.readFileSync(f.rawFile)));
    assert(!JSON.stringify(record).includes('private-example'));
    assert.equal(f.assess().needs_diagnosis,true);
    assert.throws(()=>currentCronEvidence(f.job,now,f.stateRoot),/stale/);
    const same={...record,later_runs:13,finished_zero_errors:5};
    assert.deepEqual(cronDiagnosticMaterial(same),cronDiagnosticMaterial(record));
    const changed={...record,source:{...record.source,last_failure_ms:asOf-5000}};
    assert.notDeepEqual(cronDiagnosticMaterial(changed),cronDiagnosticMaterial(record));
  }
});

test('the aggregate retains only bounded job-specific reasons and partitions missing counters', () => {
  execFileSync('python3',['-B','-c',String.raw`
import importlib.util,sqlite3,time
spec=importlib.util.spec_from_file_location('discovery','scripts/company-discover.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
db=sqlite3.connect(':memory:');db.row_factory=sqlite3.Row
db.execute('CREATE TABLE cron_run_log(id INTEGER PRIMARY KEY,job_name TEXT,cron_expression TEXT,started_at INTEGER,finished_at INTEGER,eligible INTEGER,sent INTEGER,skipped INTEGER,errors INTEGER,last_error TEXT,reason TEXT)')
n=int(time.time()*1000)
def add(name,reason,errors=None,sent=0,skipped=1,exception=None,finished=True,schedule='hour'):
    start=n-90000+db.total_changes*1000
    db.execute('INSERT INTO cron_run_log VALUES(NULL,?,?,?,?,?,?,?,?,?,?)',
               (name,schedule,start,start+1 if finished else None,None,sent,skipped,errors,exception,reason))
ops='ops_alerts'
add(ops,'billing:ok watch:ok')
add(ops,'send_failed',1)
add(ops,'send_failed cloudflare:paused',1)
add(ops,'sendXfailed',1)
add(ops,'other',1,exception='private example')
add(ops,'billing:ok watch:ok')
add(ops,'billing:unjudged(sample) watch:unjudged(sample)')
add(ops,'billing_catalog_and_purchase_rate:unassessable watch_population_rate:unassessable')
add(ops,'all_muted:private example')
add(ops,'alert_email_unset',sent=None)
add(ops,'private example',sent=1,skipped=None)
add(ops,'allXmuted:not a match')
add(ops,'billing:ok watch:ok',skipped=0)
add(ops,'billing:ok watch:ok',errors=0)
add(ops,'billing:ok watch:ok',finished=False)
add(ops,'send_failed',1,schedule='other')
add('daily_actions','summary delivery_error=unavailable',1,exception='daily_actions_delivery: unavailable')
add('daily_actions','alert_email_unset',0)
add('daily_actions','send_failed',1)
add('reminder_event_retention','invalid_scheduled_time',1)
add('reminder_event_retention','invalid_scheduled_time',0)
add('other','send_failed',1)
by={(r['job_name'],r['cron_expression']):r for r in db.execute(m.CLOUDFLARE_HEALTH_SQL)}
r=by[ops,'hour']
assert [r[k] for k in ('failures','known_failures','later_runs','later_missing_errors','later_zero_errors')]==[4,2,10,8,1]
assert [r[k] for k in ('ops_later_output','ops_later_muted','ops_later_no_notification','ops_later_unconfigured')]==[1,1,3,1]
assert by[ops,'other']['known_failures']==1 and by[ops,'other']['ops_later_output']==0
assert [by[name,'hour']['known_failures'] for name in ('daily_actions','reminder_event_retention','other')]==[1,1,0]
`],{encoding:'utf8'});
});

test('diagnostic detail never promotes omitted counters, exposes private text or changes the recovery gate', t => {
  const f=fixture(t), meta={changed_db:false,rows_written:0};
  const collect=()=>{f.save(meta);return currentCronDiagnosticInput(f.job,now,f.stateRoot);};
  const job='ops_alerts';
  Object.assign(f.job,{id:'cloudflare:simplememo-api:'+job,name:job});
  Object.assign(f.row,{job_name:job,latest_reason:'sensitive output',latest_errors:null,
    runs_with_output:1,later_runs:14,later_zero_errors:2,later_missing_errors:11});
  const legacy=collect();
  assert.equal(legacy.state,'post_failure_history');
  assert.equal(legacy.detail,undefined);
  const detail={known_failures:1,ops_later_output:1,ops_later_muted:2,ops_later_no_notification:6,ops_later_unconfigured:1};
  Object.assign(f.row,detail);
  const first=collect();
  assert.equal(first.finished_missing_errors,11);
  assert.equal(first.finished_zero_errors,2);
  assert.equal(first.incomplete_or_unclassified,1);
  assert.deepEqual(first.detail,{failure_kind:'alert_send_failed',matched_failures:1,unclassified_failures:0,
    missing_error_counter:{output_recorded:1,muted:2,no_notification:6,recipient_unset:1,unclassified:1}});
  assert(!JSON.stringify(first).includes('sensitive output'));
  assert.equal(f.assess().needs_diagnosis,true);
  f.row.known_failures=0;
  const unknown=collect();
  assert.equal(unknown.detail.failure_kind,null);
  assert.equal(unknown.detail.unclassified_failures,1);
  assert.notDeepEqual(cronDiagnosticMaterial(unknown),cronDiagnosticMaterial(first));
  f.row.known_failures=1;
  f.row.ops_later_no_notification++;f.row.later_missing_errors++;f.row.later_runs++;
  assert.deepEqual(cronDiagnosticMaterial(collect()),cronDiagnosticMaterial(first));
  f.row.ops_later_unconfigured=0;
  assert.notDeepEqual(cronDiagnosticMaterial(collect()),cronDiagnosticMaterial(first));
  Object.assign(f.row,{later_missing_errors:11,later_runs:14});
  for(const bad of [{known_failures:2},{known_failures:-1},{ops_later_output:2},{ops_later_muted:1.5},
    {ops_later_unconfigured:true},{ops_later_no_notification:9},{ops_later_output:undefined}]) {
    Object.assign(f.row,detail,bad);assert.equal(collect().state,'unavailable');
  }
  for(const [name,kind] of [['daily_actions','daily_report_delivery_failed'],['reminder_event_retention','invalid_slot']]) {
    Object.assign(f.job,{name,id:'cloudflare:simplememo-api:'+name});
    Object.assign(f.row,detail,{job_name:name,cron_expression:name==='daily_actions'?'0 * * * *':'30 22 * * *'});
    assert.equal(collect().state,'unavailable');
    Object.assign(f.row,{ops_later_output:0,ops_later_muted:0,ops_later_no_notification:0,ops_later_unconfigured:0});
    assert.deepEqual(collect().detail,{failure_kind:kind,matched_failures:1,unclassified_failures:0});
  }
});

test('archived counts reject stale or altered data, unverified writes, wrong schedules and invalid totals',t=>{
  const f=fixture(t), meta={changed_db:false,rows_written:0};
  const collect=()=>currentCronDiagnosticInput(f.job,now,f.stateRoot);
  Object.assign(f.job,{id:'cloudflare:simplememo-api:daily_actions',name:'daily_actions'});
  Object.assign(f.row,{job_name:f.job.name,later_runs:20,later_zero_errors:20,later_missing_errors:0});
  f.save(meta);assert.equal(collect().state,'post_failure_history');
  const base={...f.row};
  for(const change of [{later_runs:21},{later_runs:undefined},{later_zero_errors:0},
    {later_missing_errors:1},{later_missing_errors:-1},{later_zero_errors:1.5},
    {latest_errors:null},{latest_thrown:1},{last_failure:base.last_run},
    {cron_expression:'30 22 * * *'}]) {
    Object.assign(f.row,base,change);f.save(meta);assert.equal(collect().state,'unavailable');
  }
  Object.assign(f.row,base);
  for(const m of [undefined,{...meta,rows_written:1},{...meta,changed_db:true}]) {
    f.save(m);assert.equal(collect().state,'unavailable');
  }
  f.save(meta);
  assert.equal(currentCronDiagnosticInput(f.job,new Date('2026-09-14T09:00:00Z'),f.stateRoot).state,'unavailable');
  fs.appendFileSync(f.rawFile,'\n');assert.equal(collect().state,'unavailable');
  f.save(meta);f.job.execution_state='disabled';assert.equal(collect().state,'unavailable');
  assert.equal(f.assess().needs_diagnosis,true);
});

test('discovery selects only the pinned local CLI and validates it before granting the observe profile',()=>{
  execFileSync('python3',['-B','-c',String.raw`
import importlib.util, tempfile, hashlib
from pathlib import Path
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('discovery','scripts/company-discover.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
calls=[]
def fake(args,cwd,timeout):
    calls.append((args,cwd,timeout))
    return '[]'
with tempfile.TemporaryDirectory() as tmp, patch.object(Path,'home',return_value=Path(tmp)):
    home=Path(tmp)
    book=home/'.config/cloudflare/simplememo/RUNBOOK.md'
    book.parent.mkdir(parents=True);book.write_text('fixture')
    m.run=fake
    m.cloudflare_health()
    fallback=calls.pop()[0]
    assert fallback[1:5]==['observe','npx','wrangler@4.129.0','d1']
    package=home/'.npm/_npx'/hashlib.sha512(b'wrangler@4.129.0').hexdigest()[:16]/'node_modules/wrangler'
    for name in m.WRANGLER_FILES:
        f=package/name;f.parent.mkdir(parents=True,exist_ok=True);f.write_text(name)
    def rejects():
        try: m.cloudflare_health()
        except (OSError,ValueError): pass
        else: raise AssertionError('unsafe CLI admitted')
        assert not calls
    rejects()
    m.WRANGLER_FILES={k:hashlib.sha256(k.encode()).hexdigest() for k in m.WRANGLER_FILES}
    launcher=package/'bin/wrangler.js'
    launcher.chmod(0o600);rejects()
    launcher.chmod(0o700)
    m.cloudflare_health()
    args,cwd,timeout=calls.pop()
    assert args[:3]==[str(home/'.local/bin/simplememo-cf'),'observe',str(package/'bin/wrangler.js')]
    assert args[3:]==fallback[4:]==['d1','execute','simplememo_reminders','--remote','--command',m.CLOUDFLARE_HEALTH_SQL,'--json']
    assert cwd==home/'simplememo-api' and timeout==90
    cli=package/'wrangler-dist/cli.js'
    cli.write_bytes(b'wrong');rejects()
    cli.write_text('wrangler-dist/cli.js')
    cli.chmod(0o666);rejects()
    cli.chmod(0o600)
    moved=cli.with_suffix('.other');cli.rename(moved);cli.symlink_to(moved);rejects()
    cli.unlink();moved.rename(cli)
    parent=package/'bin';alternate=package/'other'
    parent.rename(alternate);parent.symlink_to(alternate);rejects()
    parent.unlink();alternate.rename(parent)
    (package/'package.json').unlink();rejects()
`],{encoding:'utf8'});
});

test('group reported GitHub startup holds once without clearing history or changing selector permission',()=>{
  const check={state:'account_billing_or_spending_limit',run_id:91,run_attempt:2,runner_assigned:false,
    steps:0,source_observed_at:'2026-12-26T04:00:00Z'};
  const valid={id:'github:sample:1',execution_state:'scheduled',health:{state:'failure',startup_check:check}};
  const retained=[valid,{...valid,id:'github:sample:2',execution_state:'disabled'},
    {...valid,id:'github:sample:3',health:{state:'failure',startup_check:{...check,runner_assigned:true}}},
    {...valid,id:'github:sample:4',health:{state:'failure',startup_check:{...check,steps:1}}},
    {...valid,id:'github:sample:5',health:{state:'failure',startup_check:{state:'metadata_read_failed'}}}];
  const s=failureReportingSummary(retained);
  assert.equal(s.retained_failure_states,5);
  assert.equal(s.counts.registered_owner_needs_verification,4);
  assert.equal(s.counts.disabled_history,1);
  assert.equal(s.counts.active_diagnosis_required,0);
  assert.deepEqual(s.github_startup_holds, [{id:valid.id,run_id:91,attempt:2,observed_at:check.source_observed_at}]);
  assert.equal(reportFailure(valid).reporting_context.existing_selector_diagnosis_candidate,false);
});
