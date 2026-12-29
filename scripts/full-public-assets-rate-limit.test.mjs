import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {runChecks,LIMITS,ORIGIN,sha256,parseManifest,verifyResponse,checkSecondaryHtml,boundedRetryAfter,expectedMime,PRODUCTION_PACING} from './full-public-assets-readback.mjs';
import {decide,inputFilter} from './full-public-assets-due.mjs';

// Controlled requests and a fake clock only: no HTTP, public delivery or runtime-success claim.
process.umask(0o077);
const HERE=path.dirname(fileURLToPath(import.meta.url));
const SOURCE_COMMIT='4bbec239663b52994c7ae6cf93e6c18cd9deba50';
const canonical=d=>Buffer.from(JSON.stringify(d,null,2)+'\n');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
class FakeClock{
 time=Date.parse('2026-10-01T00:00:00Z');next=1;timers=new Map();
 now=()=>this.time;
 setTimeout=(fn,ms)=>{const id=this.next++;this.timers.set(id,{at:this.time+Math.max(0,ms),fn});return id;};
 clearTimeout=id=>this.timers.delete(id);
 delay=(ms,signal)=>new Promise((resolve,reject)=>{if(signal.aborted){reject(signal.reason);return;}let id;const abort=()=>{this.clearTimeout(id);signal.removeEventListener('abort',abort);reject(signal.reason);};signal.addEventListener('abort',abort,{once:true});id=this.setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);});
 async finish(p){
  let settled=false,result,error;p.then(r=>{result=r;settled=true;},e=>{error=e;settled=true;});
  for(let n=0;n<10000&&!settled;n++){
   await flush();if(settled)break;
   const entries=[...this.timers].sort((a,b)=>a[1].at-b[1].at||a[0]-b[0]);if(!entries.length){await new Promise(resolve=>setTimeout(resolve,5));continue;}
   const [id,timer]=entries[0];this.time=timer.at;this.timers.delete(id);timer.fn();
  }
  assert(settled,'Controlled fixture bounded pump');if(error)throw error;return result;
 }
}
function fixture(count=9){
 const dir=fs.mkdtempSync(path.join(HERE,'.rate-safety-'));const root=path.join(dir,'checkout');fs.mkdirSync(root);
 const bodies=new Map(),entries=[];
 for(let n=1;n<=count;n++){const p='/assets/downloads/rate-safety/'+n+'.txt',body=Buffer.from('pinned body '+n+'\n');const dest=path.join(root,p.slice(1));fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,body);bodies.set(p,body);entries.push({collection:'C22',role:'original',path:p,bytes:body.length,sha256:sha256(body)});}
 const manifestBytes=canonical({version:1,origin:ORIGIN,collections:[{id:'C22',expectedEntries:count,originalRawCount:count,followupRawCount:0,editorialCount:0,sourceMapSha256:'a'.repeat(64)}],entries});
 return {dir,root,bodies,manifestBytes,outputDir:path.join(dir,'evidence'),sourceCommit:SOURCE_COMMIT,remove:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
function responder(clock,bodies,select=()=>({})){const starts=[],aborts=[];
 const request=(row,signal)=>{
  starts.push({ordinal:row.ordinal,at:clock.now()});const {status=200,delay=0,retryAfter=null,body=bodies.get(row.path),mime=row.kind==='secondary-html'?'text/html':expectedMime(row)[0],hang=false}=select(row);
  return new Promise((resolve,reject)=>{let timer;
   const abort=()=>{clock.clearTimeout(timer);aborts.push(row.ordinal);signal.removeEventListener('abort',abort);reject(signal.reason);};
   const respond=()=>{signal.removeEventListener('abort',abort);let sent=false;resolve({status,headers:{get:name=>name==='content-type'?mime:name==='retry-after'?retryAfter:null},body:{getReader:()=>({read:async()=>{if(signal.aborted)throw signal.reason;if(sent)return {done:true};sent=true;return {done:false,value:body};}})}});};
   if(signal.aborted){abort();return;}signal.addEventListener('abort',abort,{once:true});if(delay>0)timer=clock.setTimeout(respond,delay);else if(!hang)respond();
  });
 };return {request,starts,aborts};}
async function execute(f,select,{requestMs=LIMITS.requestMs,overallMs=LIMITS.overallMs,observeRequest}={}){
 const clock=new FakeClock(),r=responder(clock,f.bodies,select);
 const report=await clock.finish(runChecks({root:f.root,manifestBytes:f.manifestBytes,sourceCommit:f.sourceCommit,outputDir:f.outputDir,mode:'production',testTiming:{now:clock.now,delay:clock.delay},request:r.request,requestMs,overallMs,...(observeRequest?{observeRequest}: {})}));
 return {report,clock,...r};
}

test('global starts remain >=1s apart while respecting maximum four active requests',async()=>{
 const f=fixture(9);try{const {report,starts,clock}=await execute(f,()=>({delay:4000}));assert.equal(PRODUCTION_PACING.minStartGapMs,1000);assert.equal(starts[0].at-clock.time+report.elapsedMs,PRODUCTION_PACING.cooldownMs);assert.equal(report.mode,'private-production-pacing-test');assert.equal(report.productionPacing.actualInitialCooldownMs,PRODUCTION_PACING.cooldownMs);assert.equal(report.status,'PASS');assert.equal(report.passed,9);assert.equal(report.maxActiveRequests,4);assert.equal(report.retryCount,0);assert.equal(starts.length,9);for(let i=1;i<starts.length;i++)assert(starts[i].at-starts[i-1].at>=1000);assert(report.entries.every(e=>e.attempts===1));}finally{f.remove();}
});
test('429 stops every new request, cancels other in-flight requests, preserves failure body and unattempted queue',async()=>{
 const f=fixture(9);const errorBody=Buffer.from('bounded rate-limited response\n');try{
  const {report,starts,aborts}=await execute(f,row=>row.ordinal===4?{delay:100,status:429,retryAfter:'7',body:errorBody}:{delay:6000});
  assert.deepEqual(starts.map(x=>x.ordinal),[1,2,3,4]);assert.deepEqual(aborts.sort(),[1,2,3]);assert.equal(report.status,'INCOMPLETE');assert.equal(report.completed,false);assert.equal(report.failed,1);assert.equal(report.incomplete,8);assert.equal(report.passed,0);assert.equal(report.retryCount,0);
  const failed=report.entries[3];assert.equal(failed.status,429);assert.equal(failed.state,'FAILED');assert.equal(failed.truncated,false);assert.equal(failed.actualSha256,sha256(errorBody));assert(fs.readFileSync(path.join(f.outputDir,failed.bodyArtifact)).equals(errorBody));assert.deepEqual(failed.retryAfter,{state:'recorded',kind:'delay-seconds',seconds:7,retry:false});
  assert(report.entries.slice(0,3).every(e=>e.state==='INCOMPLETE'&&e.attempts===1));assert(report.entries.slice(4).every(e=>e.state==='INCOMPLETE'&&e.attempts===0&&!e.bodyArtifact));assert(starts.every(x=>x.at<=report.rateLimitObserved.observedAtMs));
 }finally{f.remove();}
});
test('429 on final target remains FAILED, never all-pass or retried',async()=>{const f=fixture(1);try{const {report,starts}=await execute(f,()=>({status:429,retryAfter:'Wed, 01 Oct 2026 00:00:05 GMT'}));assert.equal(report.status,'FAILED');assert.equal(report.failed,1);assert.equal(report.completed,true);assert.equal(starts.length,1);assert.equal(report.rateLimitObserved.retryAfter.kind,'http-date');assert.equal(report.retryCount,0);}finally{f.remove();}});
test('deadline while waiting for next global slot performs zero additional GETs',async()=>{
 const f=fixture(4);try{const {report,starts}=await execute(f,()=>({}),{overallMs:PRODUCTION_PACING.cooldownMs+500});assert.equal(starts.length,1);assert.equal(report.passed,1);assert.equal(report.failed,0);assert.equal(report.incomplete,3);assert.equal(report.status,'INCOMPLETE');assert.equal(report.interruption,'overall-ceiling');assert(report.entries.slice(1).every(e=>e.attempts===0));}finally{f.remove();}
});
test('overall deadline cancels active requests without turning them or queued rows into success',async()=>{
 const f=fixture(7);try{const {report,starts,aborts}=await execute(f,()=>({delay:7000}),{overallMs:PRODUCTION_PACING.cooldownMs+2500});assert.deepEqual(starts.map(e=>e.ordinal),[1,2,3]);assert.deepEqual(aborts.sort(),[1,2,3]);assert.equal(report.passed,0);assert.equal(report.failed,0);assert.equal(report.incomplete,7);assert.equal(report.status,'INCOMPLETE');assert.equal(report.elapsedMs,PRODUCTION_PACING.cooldownMs+2500);}finally{f.remove();}
});
test('signal cancellation preserves explicit incomplete state and no later requests',async()=>{
 const f=fixture(5);try{const {report,starts}=await execute(f,()=>({delay:6000}),{observeRequest:row=>{if(row.ordinal===2)process.emit('SIGTERM');}});assert.deepEqual(starts.map(e=>e.ordinal),[1]);assert.equal(report.status,'INCOMPLETE');assert.equal(report.interruption,'SIGTERM');assert.equal(report.passed,0);assert.equal(report.incomplete,5);}finally{f.remove();}
});
test('request timeout remains failure, one attempt, with bounded partial evidence',async()=>{
 const f=fixture(2);try{const {report,starts}=await execute(f,()=>({hang:true}),{requestMs:20});assert.equal(report.failed,2);assert.equal(report.status,'FAILED');assert.equal(report.completed,true);assert.equal(starts.length,2);assert(report.entries.every(e=>e.error==='request-timeout'&&e.attempts===1&&e.truncated===true));}finally{f.remove();}
});
test('production rejects request/clock/observer/spacing/limit overrides before creating output',async()=>{
 const f=fixture(1);try{const base={root:f.root,manifestBytes:f.manifestBytes,sourceCommit:SOURCE_COMMIT,outputDir:f.outputDir};for(const override of [{request:async()=>{}},{clock:new FakeClock()},{observeRequest:()=>{}},{startIntervalMs:0},{concurrency:5},{requestMs:9999},{overallMs:599999},{testTiming:{now:()=>0,delay:async()=>{}}}]){await assert.rejects(runChecks({...base,...override}));assert.equal(fs.existsSync(f.outputDir),false);}assert.deepEqual({attempts:LIMITS.attempts,concurrency:LIMITS.concurrency,startIntervalMs:PRODUCTION_PACING.minStartGapMs,requestMs:LIMITS.requestMs,overallMs:LIMITS.overallMs},{attempts:1,concurrency:4,startIntervalMs:1000,requestMs:10000,overallMs:600000});}finally{f.remove();}
});
test('bounded Retry-After records numeric/date values, does not record arbitrary header contents or retry',()=>{
 const now=Date.parse('2026-10-01T00:00:00Z');assert.deepEqual(boundedRetryAfter(null,now),{state:'absent'});assert.equal(boundedRetryAfter('86400',now).seconds,86400);assert.equal(boundedRetryAfter('Thu, 01 Oct 2026 00:00:03 GMT',now).delayMs,3000);for(const value of ['86401','9999999999','-1','0.5','not-a-date','x'.repeat(129),'Fri, 02 Oct 2026 00:00:01 GMT'])assert.deepEqual(boundedRetryAfter(value,now),{state:'invalid_or_out_of_bounds'});
});
test('original raw equality contract rejects wrong status, MIME, bytes, SHA and truncation',()=>{const e={path:'/assets/downloads/a.txt',bytes:3,sha256:sha256(Buffer.from('abc'))},r={status:200,mime:'text/plain',bytes:3,sha256:e.sha256,truncated:false};verifyResponse(e,r);for(const wrong of [{status:429},{mime:'text/html'},{bytes:2},{sha256:'b'.repeat(64)},{truncated:true}])assert.throws(()=>verifyResponse(e,{...r,...wrong}));});
test('source/hash and secondary noindex preflight remain strict and issue no requests on failure',async()=>{
 const f=fixture(1);try{fs.writeFileSync(path.join(f.root,'assets/downloads/rate-safety/1.txt'),'wrong');const {report,starts}=await execute(f,()=>({}));assert.equal(starts.length,0);assert.equal(report.status,'FAILED');assert.equal(report.phase,'preflight_failed');const target={expectedTitle:'Pinned title',canonical:ORIGIN+'/obsidian/uri-scheme/results/',index:false};const head=`<head><title>Pinned title</title><link rel="canonical" href="${target.canonical}"><meta name="robots" content="noindex,follow"></head>`;checkSecondaryHtml(Buffer.from(head),target);assert.throws(()=>checkSecondaryHtml(Buffer.from(head.replace('noindex,follow','index,follow')),target));assert.throws(()=>parseManifest(canonical([])));}finally{f.remove();}
});
test('all manifest-pinned raw assets and secondary HTML must pass unchanged checks',async()=>{
 const root=process.cwd(),manifestBytes=fs.readFileSync(path.join(root,'data/full-public-assets-manifest.json')),m=parseManifest(manifestBytes);const expectedRaw=m.entries.length,expectedHtml=(m.secondaryHtml??[]).length,expectedTotal=expectedRaw+expectedHtml,expectedElapsedMs=PRODUCTION_PACING.cooldownMs+(expectedTotal-1)*PRODUCTION_PACING.minStartGapMs;const dir=fs.mkdtempSync(path.join(HERE,'.rate-safety-'));try{
  const bodies=new Map();for(const e of m.entries)bodies.set(e.path,fs.readFileSync(path.join(root,e.path.slice(1))));for(const e of m.secondaryHtml??[])bodies.set(e.path,fs.readFileSync(path.join(root,e.sourceFile)));
  const {report,starts}=await execute({root,dir,manifestBytes,bodies,sourceCommit:SOURCE_COMMIT,outputDir:path.join(dir,'evidence')},()=>({}));assert.equal(report.mode,'private-production-pacing-test');assert.match(report.pacingClockScope,/no real production HTTP or delivery claim/);assert.equal(report.status,'PASS');assert.equal(report.passed,expectedTotal);assert.equal(report.rawEntries,expectedRaw);assert.equal(report.secondaryHtmlEntries,expectedHtml);assert.equal(report.dedicatedTargets,expectedTotal);assert.equal(report.failed,0);assert.equal(report.incomplete,0);assert.equal(report.completed,true);assert.equal(report.retryCount,0);assert.equal(starts.length,expectedTotal);assert(report.entries.filter(e=>e.kind==='raw').every(e=>e.rawByteEquality&&e.actualSha256===e.sha256));assert.equal(report.entries.filter(e=>e.kind==='raw').length,expectedRaw);const html=report.entries.filter(e=>e.kind==='secondary-html');assert.equal(html.length,expectedHtml);assert(html.every(e=>e.index===false&&e.rawByteEquality===false));assert.equal(report.elapsedMs,expectedElapsedMs);for(let i=1;i<starts.length;i++)assert(starts[i].at-starts[i-1].at>=1000);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('deadline inside initial upstream60s cooldown starts no requests',async()=>{
 const f=fixture(4);try{const {report,starts}=await execute(f,()=>({}),{overallMs:500});assert.equal(starts.length,0);assert.equal(report.passed,0);assert.equal(report.failed,0);assert.equal(report.incomplete,4);assert.equal(report.status,'INCOMPLETE');assert(report.entries.every(e=>e.attempts===0));}finally{f.remove();}
});
test('upstream C23 exactly two nonstandard namespaces remain permitted; arbitrary siblings rejected',()=>{
 const f=fixture(1);try{const m=parseManifest(f.manifestBytes);m.collections[0].id='C23';m.collections[0].expectedEntries=2;m.collections[0].originalRawCount=2;m.entries=[{...m.entries[0],collection:'C23',path:'/assets/data/obsidian-uri-generator-fixed-results.json'},{...m.entries[0],collection:'C23',path:'/js/obsidian-uri-generator.js'}];assert.equal(parseManifest(canonical(m)).entries.length,2);for(const bad of ['/assets/data/other.json','/js/other.js']){const wrong=structuredClone(m);wrong.entries[0].path=bad;assert.throws(()=>parseManifest(canonical(wrong)));}}finally{f.remove();}
});

// Which main runs read the assets at all (full-public-assets-due.mjs). A wrong skip would look like a check that passed.
const TODAY='2026-12-29',SAME='a'.repeat(40),BEFORE='c'.repeat(40),OTHER='b'.repeat(40),GOING={status:'in_progress',conclusion:null};
/** A green main run of today with the same inputs, except for what `x` says. */
const mainRun=(id,start,end,x={})=>({id,event:'workflow_run',status:'completed',conclusion:'success',head_sha:SAME,run_attempt:1,run_started_at:`${TODAY}T${start}:00Z`,updated_at:`${TODAY}T${end}:00Z`,...x});
const own=mainRun(9,'10:00','10:00',GOING); // the deciding run is in GitHub's list as well
const eve=mainRun(0,'','',{head_sha:BEFORE,run_started_at:'2026-12-28T23:00:00Z',updated_at:'2026-12-28T23:09:00Z'}); // the last one of yesterday
const changed=sha=>sha===OTHER?'_headers':undefined,decideAfter=(...runs)=>decide([own,...runs,eve],TODAY,changed);
test('a green run of today is enough to skip if the inputs are the same there and on the commit before',()=>{
 for(const [why,...runs] of [
  ['green today',mainRun(1,'03:00','03:09')],
  ['another run with the same inputs is still going',mainRun(2,'09:58','09:58',GOING),mainRun(1,'03:00','03:09')],
  ['a red run was over before',mainRun(2,'03:20','03:29'),mainRun(1,'03:00','03:09',{conclusion:'failure'})],
  ['other inputs were over two commits ago, more than an hour before',mainRun(3,'03:40','03:49'),mainRun(2,'02:40','02:49',{head_sha:BEFORE}),mainRun(1,'02:20','02:29',{head_sha:OTHER})],
  ['a job that never ran has the same inputs',mainRun(2,'05:00','05:01',{conclusion:'skipped'}),mainRun(1,'03:00','03:09')],
  ['a pull request says nothing',mainRun(2,'04:00','04:09',{event:'pull_request',conclusion:'failure',head_sha:OTHER}),mainRun(1,'03:00','03:09')],
 ]){const result=decideAfter(...runs);assert.equal(result.read,false,`${why}: ${result.because}`);assert.match(result.because,/^run \d of today /);}
});
test('everything else is read, with its reason',()=>{
 const yesterday={run_started_at:'2026-12-28T23:59:00Z'},firstOfDay=/^no run that started on 2026-12-29 \(UTC\) has finished yet$/;
 for(const [why,because,...runs] of [
  ['the first run',firstOfDay],
  ['the last run started yesterday',firstOfDay,mainRun(1,'00:00','00:08',yesterday)],
  ['the first run of today is still going',firstOfDay,mainRun(2,'09:58','09:58',GOING),mainRun(1,'00:00','00:08',yesterday)],
  ['only a pull request is green',firstOfDay,mainRun(1,'04:00','04:09',{event:'pull_request'})],
  ['only a job that never ran',firstOfDay,mainRun(1,'03:00','03:01',{conclusion:'skipped'})],
  ...['failure','cancelled','timed_out','startup_failure','neutral',null].map(conclusion=>
   [`ended as ${conclusion}`,new RegExp(`^run 2 ended as ${conclusion}$`),mainRun(2,'04:00','04:09',{conclusion}),mainRun(1,'03:00','03:09')]),
  ['a red run ended while the last one was going',/^run 1 ended as failure$/,mainRun(2,'03:05','03:14'),mainRun(1,'03:00','03:09',{conclusion:'failure'})],
  ['a red run ended in the second the last one started',/^run 1 ended as failure$/,mainRun(2,'03:09','03:18'),mainRun(1,'03:00','03:09',{conclusion:'failure'})],
  ['a slow red run ended after the last one',/^run 1 ended as cancelled$/,mainRun(2,'03:05','03:08'),mainRun(1,'03:00','03:10',{conclusion:'cancelled'})],
  ['no end is known for a red run',/^run 1 ended as failure$/,mainRun(2,'03:20','03:29'),mainRun(1,'03:00','03:09',{conclusion:'failure',updated_at:undefined})],
  ['an input differs',/^_headers is not the same as in run 2 \(b{40}\)$/,mainRun(2,'04:00','04:09',{head_sha:OTHER}),mainRun(1,'03:00','03:09')],
  ['the commit before had other inputs, and may still have been live',/^_headers .* run 1 /,
   ...[mainRun(3,'05:00','05:09'),mainRun(2,'03:20','03:29')].map(r=>({...r,head_sha:BEFORE})),mainRun(1,'03:00','03:09',{head_sha:OTHER})],
  ['other inputs were over two commits ago, but within the hour',/^_headers .* run 1 /,mainRun(3,'03:40','03:49'),mainRun(2,'03:20','03:29',{head_sha:BEFORE}),mainRun(1,'03:00','03:09',{head_sha:OTHER})],
  ['no run shows these inputs an hour before',/^_headers .* run 1 /,mainRun(3,'03:40','03:49'),mainRun(2,'02:41','02:50',{head_sha:BEFORE}),mainRun(1,'01:00','01:09',{head_sha:OTHER})],
  ['the run on the commit before was red',/^run 1 ended as failure$/,mainRun(2,'03:20','03:29'),mainRun(1,'03:00','03:09',{head_sha:BEFORE,conclusion:'failure'})],
  ['only a job that never ran saw the other inputs',/^_headers .* run 2 /,mainRun(2,'05:00','05:01',{conclusion:'skipped',head_sha:OTHER}),mainRun(1,'03:00','03:09')],
  ['only a job that never ran saw the commit before',/^_headers .* run 1 /,mainRun(2,'03:20','03:29'),mainRun(1,'03:00','03:01',{conclusion:'skipped',head_sha:OTHER})],
  ['changed and changed back while the last one was going',/^_headers .* run 1 /,mainRun(3,'03:05','03:14'),mainRun(2,'03:03','03:12',{head_sha:BEFORE}),mainRun(1,'03:02','03:11',{head_sha:OTHER})],
  ['changed back while the other inputs are being checked',/^_headers .* run 2 /,mainRun(2,'09:55','09:55',{...GOING,head_sha:OTHER}),mainRun(1,'03:00','03:09')],
  ['started again by hand',/^run 1 was started again by hand /,mainRun(1,'03:00','03:09',{run_attempt:2})],
  ['a red run is being started again',/^run 1 was started again by hand /,mainRun(2,'03:20','03:29'),mainRun(1,'09:50','09:50',{...GOING,run_attempt:2})],
 ]){const result=decideAfter(...runs);assert.equal(result.read,true,why);assert.match(result.because,because,why);}
 assert.deepEqual(decide([own,mainRun(1,'03:00','03:09')],TODAY,changed),{read:true,because:'no run on an earlier commit is known since yesterday'});
 // Shortly after midnight no run in the list may be an hour old: then every one of them has to fit.
 const lateYesterday=(id,start,end,head_sha)=>mainRun(id,'','',{head_sha,run_started_at:`2026-12-28T${start}:00Z`,updated_at:`2026-12-28T${end}:00Z`});
 assert.match(decide([own,mainRun(3,'00:20','00:29'),lateYesterday(2,'23:50','23:59',BEFORE),lateYesterday(1,'23:30','23:39',OTHER)],TODAY,changed).because,/^_headers .* run 1 /);
});
test('every file that can change the answer is an input, and an ordinary change is not',()=>{
 const repo=path.join(HERE,'..'),m=parseManifest(fs.readFileSync(path.join(repo,'data/full-public-assets-manifest.json'))),isInput=inputFilter(m);
 // The script and the workflow have to be among them: only then did an earlier green run follow the same rule.
 const checker=['scripts/full-public-assets-due.mjs','.github/workflows/gsc-indexing.yml','scripts/full-public-assets-readback.mjs','data/full-public-assets-manifest.json','.github/node-version'];
 for(const file of [...checker,...m.entries.map(e=>e.path.slice(1)),...m.secondaryHtml.map(e=>e.sourceFile)]){assert(isInput(file),file);assert(fs.existsSync(path.join(repo,file)),file);}
 for(const file of ['_headers','_redirects','_routes.json','_worker.js/index.js','functions/_middleware.js','functions/lib/ahrefs.js',
  '.gitattributes','assets/.gitattributes','.assetsignore','.node-version','package.json','wrangler.toml'])assert(isInput(file),file);
 for(const file of ['index.html','en/index.html','sitemap.xml','robots.txt','llms.txt','CLAUDE.md','favicon.ico','assets/style.css',
  'docs/_headers','data/guard-shapes.json','scripts/seo-check.js','.github/workflows/seo-check.yml'])assert(!isInput(file),file);
 // The list is complete only as long as the checker and the functions load nothing from elsewhere.
 const functions=fs.readdirSync(path.join(repo,'functions'),{recursive:true}).filter(f=>/\.[cm]?[jt]s$/.test(f)).map(f=>`functions/${f}`);assert(functions.length>5);
 for(const file of [...checker.filter(f=>f.endsWith('.mjs')),...functions])for(const [,from] of fs.readFileSync(path.join(repo,file),'utf8').matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g))
  assert(from.startsWith('node:')||isInput(path.posix.join(path.posix.dirname(file),from)),`${file} loads ${from}`);
});
test('the workflow skips only the read, only on main and only on skip=true',()=>{
 const yml=fs.readFileSync(path.join(HERE,'../.github/workflows/gsc-indexing.yml'),'utf8'),steps=yml.split(/\n(?= {6}(?:- |#))/).filter(x=>x.startsWith('      - '));
 const index=command=>{const found=steps.flatMap((x,i)=>x.split('\n').includes(`        run: node scripts/${command}`)?[i]:[]);assert.equal(found.length,1,command);return found[0];};
 const decision=index('full-public-assets-due.mjs'),read=index('full-public-assets-readback.mjs --live');
 assert.equal(read,decision+1);assert.match(steps[decision],/\n {8}id: pinned\n/);assert.equal(yml.split('steps.pinned').length,2);
 assert.doesNotMatch(yml,/continue-on-error/);assert.match(yml,/\npermissions:\n {2}contents: read\n {2}actions: read\b[^\n]*\n\n/);
 // GitHub puts success() before a condition that names no status function. Otherwise these expressions are JavaScript, too.
 const runs=(step,event_name,ref,failedBefore,outputs)=>{
  const condition=steps[step].match(/\n {8}if: (.+)/)[1],named=/\b(?:always|success|failure|cancelled)\(\)/.test(condition);
  return Boolean(Function('always','success','github','steps',`return ${named?'':'success() && '}(${condition})`)(()=>true,()=>!failedBefore,{event_name,ref},{pinned:{outputs}}));
 };
 for(const [event,ref,reads] of [['workflow_run','refs/heads/main',true],['push','refs/heads/main',true],['push','refs/heads/claude/x',false],['pull_request','refs/pull/1/merge',false],['schedule','refs/heads/main',false]]){
  assert.equal(runs(decision,event,ref,false),reads);assert.equal(runs(decision,event,ref,true),false,'after a failed check nothing is decided');
  for(const failedBefore of [false,true])for(const outputs of [{},{skip:''},{skip:'false'},{skip:'true'}])assert.equal(runs(read,event,ref,failedBefore,outputs),reads&&outputs.skip!=='true',`${event} ${ref} ${JSON.stringify(outputs)}`);
  if(ref==='refs/heads/main')assert.equal(decideAfter(mainRun(1,'03:00','03:09',{event})).read,!reads,`${event}: a run counts if, and only if, runs of its kind read the assets`);
 }
});
test('in a shallow checkout: skip=true only when the earlier run and its commit could be compared',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pinned-due-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const [origin,root,bin,output,list,asked]=['origin','checkout','bin','output','runs','asked'].map(name=>path.join(dir,name));fs.mkdirSync(origin);fs.mkdirSync(bin);
 const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const commit=files=>{
  for(const [name,text] of Object.entries(files)){fs.mkdirSync(path.dirname(path.join(origin,name)),{recursive:true});fs.writeFileSync(path.join(origin,name),text);}
  git(origin,'add','.');git(origin,'commit','-qm','fixture');return git(origin,'rev-parse','HEAD');
 };
 git(origin,'init','-q','-b','main');for(const key of ['uploadpack.allowAnySHA1InWant','uploadpack.allowFilter'])git(origin,'config',key,'true');
 const oldAsset=commit({'data/full-public-assets-manifest.json':JSON.stringify({entries:[{path:'/assets/a.txt'}]}),'assets/a.txt':'1','index.html':'1'});
 const [before,oldPage,head]=[{'assets/a.txt':'2'},{'index.html':'2'},{'index.html':'3'}].map(commit);
 git(dir,'clone','-q','--depth=1',pathToFileURL(origin).href,root);git(root,'config','maintenance.auto','false');
 fs.writeFileSync(path.join(bin,'gh'),'#!/bin/sh\nprintf "%s\\n" "$@" > "$GH_ASKED"\nexec cat "$GH_RUNS"\n',{mode:0o755});
 const attempt=(head_sha,env={},earlier=before)=>{ // after a green run of today at that commit, and one at `earlier`
  const now=new Date().toISOString().slice(0,19)+'Z',times={run_started_at:now,updated_at:now};fs.writeFileSync(output,'');fs.rmSync(asked,{force:true});
  fs.writeFileSync(list,[{...own,head_sha:head},{...eve,id:1,head_sha},{...eve,head_sha:earlier}].map(r=>JSON.stringify({...r,...times})+'\n').join(''));
  const child=spawnSync(process.execPath,[path.join(HERE,'full-public-assets-due.mjs')],{cwd:root,encoding:'utf8',
   env:{...process.env,PATH:bin+path.delimiter+process.env.PATH,GH_RUNS:list,GH_ASKED:asked,GITHUB_OUTPUT:output,GITHUB_RUN_ATTEMPT:'1',...env}});
  assert.equal(child.status,0,child.stderr);return {log:child.stdout,output:fs.readFileSync(output,'utf8')};
 };
 for(const sha of [head,oldPage]){
  const {log,output}=attempt(sha);assert.equal(output,'skip=true\n',log);
  assert.match(log,/^NOT READ: .*says nothing about them\.\nReason: run 1 of today .*\nTo read them now, re-run this job\.\n$/);
 }
 const yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10),question=fs.readFileSync(asked,'utf8');
 assert.match(question,/^--paginate$/m);assert(question.includes(`/workflows/gsc-indexing.yml/runs?branch=main&created=%3E%3D${yesterday}&`),question);
 for(const [reason,sha,env,earlier] of [
  [/: assets\/a\.txt is not the same as in run 1 /,oldAsset],
  [/: assets\/a\.txt is not the same as in run 0 /,oldPage,{},oldAsset],
  [/could not be compared \(Command failed: gh /,head,{GH_RUNS:path.join(dir,'missing')}],
  [/could not be compared \(Command failed: git fetch /,'f'.repeat(40)],
  [/could not be compared \(a run without a commit id\)/,'--upload-pack=x'],
  [/: this run was started again by hand/,head,{GITHUB_RUN_ATTEMPT:'2'}],
  [/: this run was started again by hand/,head,{GITHUB_RUN_ATTEMPT:'3'}],
 ]){
  const {log,output}=attempt(sha,env,earlier);assert.equal(output,'',log);assert.match(log,/^The pinned public assets are read in this run: .*\n$/);assert.match(log,reason);
 }
 assert.equal(fs.existsSync(asked),false,'a run started again by hand asks nobody');
});
