import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {waitForFonts} from './sections_wait.mjs';
import {checkArticlePalette} from './article_palette.mjs';
import {assertSectionStates} from './sections_escape.mjs';
import {editorialProfile} from './verify_production.cjs';
import {assertEditorialSectionPolicy} from './section_control.mjs';
export async function main(){
const require=createRequire(import.meta.url),pw=require('playwright');
const [baseline,candidate]=process.argv.slice(2).map(p=>fs.realpathSync(p));
assert(baseline&&candidate&&baseline!==candidate,'Two distinct site checkouts are required');
const editorial=editorialProfile(fs.readFileSync(path.join(candidate,'index.html'),'utf8'));
if(editorial){
 assert.equal(fs.readFileSync(path.join(baseline,'index.html'),'utf8'),fs.readFileSync(path.join(candidate,'index.html'),'utf8'),'Editorial control retains the entire document');
 assert.equal(fs.readFileSync(path.join(baseline,'assets/css/home-editorial.css'),'utf8'),fs.readFileSync(path.join(candidate,'assets/css/home-editorial.css'),'utf8'),'Editorial control retains the same stylesheet');
 assertEditorialSectionPolicy(fs.readFileSync(path.join(candidate,'assets/css/home-editorial.css'),'utf8'));
}
const engine=process.env.QA_BROWSER||'chromium';
const output=process.env.QA_RESULTS||'/tmp/section-qa';fs.mkdirSync(output,{recursive:true});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2','.webp':'image/webp','.avif':'image/avif','.png':'image/png','.jpg':'image/jpeg'};
async function serve(root){
 const server=http.createServer((req,res)=>{try{
  let file=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
  if(file!==root&&!file.startsWith(root+path.sep))throw Error('Outside root');
  if(fs.statSync(file).isDirectory())file=path.join(file,'index.html');
  let data=fs.readFileSync(file);const type=types[path.extname(file)]||'application/octet-stream';
  res.setHeader('Content-Type',type);
  res.setHeader('Cache-Control',path.extname(file)==='.html'?'no-store':'public, max-age=3600');
  if(/text\/|json|svg/.test(type)&&/gzip/.test(req.headers['accept-encoding']||'')){data=zlib.gzipSync(data);res.setHeader('Content-Encoding','gzip');}
  res.setHeader('Content-Length',data.length);res.end(data);
 }catch{res.writeHead(404);res.end();}});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 return {server,url:'http://127.0.0.1:'+server.address().port};
}
const servers=await Promise.all([serve(baseline),serve(candidate)]);
const options=engine==='chromium'&&process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{};
const browser=await pw[engine].launch(options),results=[];
const cases=[{width:320,js:true},{width:412,js:true},{width:768,js:true},{width:1440,js:true},{width:390,js:false}];
async function measurePage(url,label,c){
 const context=await browser.newContext({viewport:{width:c.width,height:823},javaScriptEnabled:c.js,reducedMotion:'reduce'});
 // Ten pages share one browser: the first ten scrolls of a WebKit page took up to 21 s together in CI. No check depends on these limits.
 context.setDefaultTimeout(60000);context.setDefaultNavigationTimeout(60000);
 const stage=phase=>{const value={browser:engine,width:c.width,javascript:c.js,label,phase,at:new Date().toISOString()};fs.writeFileSync(path.join(output,`${engine}-${c.width}-${c.js}-${label}-progress.json`),JSON.stringify(value,null,2));console.log(JSON.stringify(value));};
 let page=await context.newPage();
 try{
  stage('warmup-navigation');
  await page.goto(url+'/',{waitUntil:'networkidle'});await wait(500);
  stage('warmup-sections');
  for(const section of await page.locator('main > section').all()){await section.scrollIntoViewIfNeeded();await wait(150);}
  stage('warmup-fonts');await waitForFonts(page);
  await page.close();page=await context.newPage();
  stage('screen-navigation');
  await page.goto(url+'/',{waitUntil:'networkidle'});await wait(500);
  const escapeChecks={ordinary:0,fragments:[],focus:0,policy:editorial?'eager-visible':'legacy-deferred',deferralComparison:editorial?'not applicable: no deferred rendering in this layout':'candidate auto versus nondeferred control'};
  const sectionStates=p=>p.locator('main > section:not(.hero):not(.press-band)').evaluateAll(nodes=>nodes.map(n=>({visibility:getComputedStyle(n).contentVisibility})));
  if(label==='candidate'||editorial){
   const states=await sectionStates(page);assertSectionStates(states,editorial?'visible':'auto','ordinary navigation');escapeChecks.ordinary=states.length;
  }
  const headings=await page.locator('h1,h2,h3').allTextContents();
  const hero=await page.locator('.hero').boundingBox();
  await page.screenshot({path:path.join(output,`${engine}-${c.width}-${c.js}-${label}-top.png`)});
  const sections=page.locator('main > section'),count=await sections.count(),heights=[];
  for(let i=0;i<count;i++){
   const section=sections.nth(i);await section.scrollIntoViewIfNeeded();await wait(400);
   assert(await section.isVisible(),'Section is not visible '+i);
   const box=await section.boundingBox();assert(box&&box.height>0,'Empty section '+i);heights.push(box.height);
   if(i===Math.floor(count/2)||i===count-1)await page.screenshot({path:path.join(output,`${engine}-${c.width}-${c.js}-${label}-section-${i}.png`)});
  }
  const linkHashes=await page.locator('a[href^="#"]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href')).filter(v=>v&&v.length>1));
  const idHashes=await page.locator('main [id]').evaluateAll(nodes=>nodes.map(n=>'#'+encodeURIComponent(n.id)));
  const hashes=[...new Set([...linkHashes,...idHashes.slice(0,4),...idHashes.slice(-4)])];
  assert(hashes.length>0,'No native fragment targets were exercised');
  const anchors=[];
  stage('fresh-fragment-navigation');
  for(const hash of hashes){
   const id=decodeURIComponent(hash.slice(1));const target=page.locator('[id='+JSON.stringify(id)+']');
   if(await target.count()!==1)continue;
   const linked=await context.newPage();
   try{
    await linked.goto(url+'/'+hash,{waitUntil:'networkidle'});await wait(600);
    if(label==='candidate'){
     const states=await sectionStates(linked);assertSectionStates(states,'visible','fragment '+hash);escapeChecks.fragments.push({hash,sections:states.length});
    }
    const box=await linked.locator('[id='+JSON.stringify(id)+']').boundingBox();
    anchors.push({hash,y:box?.y,height:box?.height});
   }finally{await linked.close();}
  }
  await page.goto(url+'/',{waitUntil:'networkidle'});await wait(300);
  assert(anchors.length>0,'No real anchor navigation was verified');
  const lastLink=page.locator('main a[href*="apps.apple.com"]').last();await lastLink.focus();await wait(400);
  const focus=await lastLink.boundingBox();assert(focus&&focus.y<823&&focus.y+focus.height>0,'Focused CTA is outside viewport');
  if(label==='candidate'){
   const state=await lastLink.evaluate(n=>{const s=n.closest('section');return s?{visibility:getComputedStyle(s).contentVisibility}:null;});
   assertSectionStates([state],'visible','focused CTA');escapeChecks.focus=1;
  }
  stage('print-sections');
  await page.emulateMedia({media:'print'});await wait(300);
  const printHeights=[];
  // Media emulation alone can retain offscreen placeholders; inspect each actually rendered print section.
  for(const section of await page.locator('main > section').all()){
   const policy=await section.evaluate(n=>({display:getComputedStyle(n).display,closingCta:n.classList.contains('final-cta')}));
   if(editorial&&policy.display==='none'){
    assert(policy.closingCta,'Only the redundant closing download CTA may be omitted from editorial print');
   }else{await section.scrollIntoViewIfNeeded();await wait(100);}
   const printed=await section.evaluate(n=>({height:n.getBoundingClientRect().height,visibility:getComputedStyle(n).contentVisibility,display:getComputedStyle(n).display}));
   if(editorial){
    assertSectionStates([printed],'visible','editorial print section');
    if(policy.display!=='none')assert(printed.height>0,'Editorial print content is not empty');
   }
   printHeights.push(printed);
  }
  // Existing shared CSS already uses auto on four sections; compare actual print styles and geometry against the baseline below.
  await page.emulateMedia({media:'screen'});
  stage('english-navigation');
  await page.goto(url+'/en/',{waitUntil:'networkidle'});await wait(300);
  for(const section of await page.locator('main > section').all()){await section.scrollIntoViewIfNeeded();await wait(150);}
  stage('english-fonts');await waitForFonts(page);
  // font-display:optional can keep the first navigation on fallback metrics in
  // Firefox even after the font request finishes. Compare both checkouts after
  // two warmed navigations, while retaining the same geometry assertions.
  await page.reload({waitUntil:'networkidle'});await waitForFonts(page);
  await page.reload({waitUntil:'networkidle'});await waitForFonts(page);await wait(500);
  const enHeights=[];
  for(const section of await page.locator('main > section').all()){
   await section.scrollIntoViewIfNeeded();await wait(200);
   const box=await section.boundingBox();assert(box&&box.height>0,'Empty English section');enHeights.push(box.height);
  }
  const enDeferred=await page.locator('main > section').evaluateAll(nodes=>nodes.filter(n=>getComputedStyle(n).contentVisibility!=='visible').length);
  // Four existing English sections also use auto; require the exact same count as baseline.
  return {headings,hero,heights,anchors,printHeights,enHeights,enDeferred,escapeChecks};
 }catch(error){throw new Error(`${label}: ${error.message}`,{cause:error});
 }finally{await context.close();}
}
try{
 await checkArticlePalette(browser, servers[1].url, output, engine);
 // A measurement mostly waits (network idle, settling): all widths, and both checkouts of each, run side by side.
 await Promise.all(cases.map(async c=>{try{
  const [a,b]=await Promise.all([measurePage(servers[0].url,'baseline',c),measurePage(servers[1].url,'candidate',c)]);
  fs.writeFileSync(path.join(output,`${engine}-${c.width}-${c.js}-geometry.json`),JSON.stringify({baseline:a,candidate:b},null,2));
  assert.deepEqual(b.headings,a.headings,'Headings changed');
  assert.deepEqual(b.hero,a.hero,'Hero geometry changed');
  assert.equal(b.heights.length,a.heights.length,'Section count changed');
  a.heights.forEach((h,i)=>assert(Math.abs(h-b.heights[i])<1,`Section ${i} height ${h} vs ${b.heights[i]}`));
  assert.equal(b.anchors.length,a.anchors.length,'Anchor count changed');
  a.anchors.forEach((anchor,i)=>{assert.equal(b.anchors[i].hash,anchor.hash);assert(Math.abs(anchor.y-b.anchors[i].y)<2,`Anchor ${anchor.hash} moved: ${anchor.y} vs ${b.anchors[i].y}`);});
  a.printHeights.forEach((n,i)=>{assert.equal(b.printHeights[i].visibility,n.visibility,'Print style changed '+i);assert(Math.abs(n.height-b.printHeights[i].height)<1,'Print geometry changed '+i);});
  assert.equal(b.enHeights.length,a.enHeights.length,'English section inventory changed');
  a.enHeights.forEach((h,i)=>assert(Math.abs(h-b.enHeights[i])<1,'English rendered section geometry changed '+i));assert.equal(b.enDeferred,a.enDeferred,'English rendering policy changed');
  const result={browser:engine,width:c.width,javascript:c.js,sections:a.heights.length,anchors:a.anchors.length,layout:editorial?'editorial':'legacy',deferralComparison:editorial?'not applicable: all sections eager-visible':'verified',status:'success'};
  results.push(result);console.log(JSON.stringify(result));
 }catch(error){throw new Error(`${engine} ${c.width}px js=${c.js} ${error.message}`,{cause:error});}}));
}catch(error){results.push({status:'failure',error:String(error)});throw error;}
finally{
 fs.writeFileSync(path.join(output,engine+'-summary.json'),JSON.stringify(results,null,2));
 await browser.close();servers.forEach(s=>s.server.close());
}

}
if(process.argv[1]&&fs.existsSync(process.argv[1])&&import.meta.url===pathToFileURL(fs.realpathSync(process.argv[1])).href)main().catch(error=>{console.error(error);process.exitCode=1;});
