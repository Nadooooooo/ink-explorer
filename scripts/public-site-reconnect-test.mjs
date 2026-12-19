import assert from 'node:assert/strict';import {chromium,webkit}from'playwright-core';import{spawn}from'node:child_process';import{once}from'node:events';import{tmpdir}from'node:os';import{join}from'node:path';import{mkdir,writeFile}from'node:fs/promises';
// This test restarts a site process of its own. It must never act on the one
// that serves visitors, so it knows neither its name nor its port.
// RECONNECT_RUNTIME: a directory holding the site's origin-token and services.json (the API it proxies to).
const port=Number(process.env.RECONNECT_PORT||4292),runtime=process.env.RECONNECT_RUNTIME,base=`http://127.0.0.1:${port}`;
if(!runtime)throw Error('Set RECONNECT_RUNTIME to a directory holding origin-token and services.json');
if(port===4197)throw Error('Port 4197 serves visitors');
let site;
const start=async()=>{site=spawn(process.execPath,['server/public-site.mjs'],{stdio:'ignore',env:{...process.env,INK_SITE_PORT:String(port),INK_SITE_ORIGIN_TOKEN_FILE:join(runtime,'origin-token'),INK_SITE_SERVICES_FILE:join(runtime,'services.json'),INK_SITE_USAGE_FILE:join(tmpdir(),`ink-reconnect-usage-${port}.json`)}});
 for(let i=0;i<100;i++){if(await fetch(base+'/').then(response=>response.ok,()=>false))return;if(site.exitCode!==null)break;await new Promise(done=>setTimeout(done,100));}throw Error('The test site did not start');};
const stop=async()=>{if(site?.exitCode!==null)return;const gone=once(site,'exit');site.kill('SIGINT');await gone;};
process.once('exit',()=>site?.kill('SIGKILL'));await start();
const out='reports/server-migration/local-reconnect';await mkdir(out,{recursive:true});const results=[];
for(const[engine,launcher]of Object.entries({chromium,webkit})){
 const browser=await launcher.launch(engine==='chromium'?{args:['--no-sandbox']}:{});
 try{for(const[prefix,width]of [['',390],['/testnet',1440]]){
  const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage(),errors=[];let documents=0,sockets=0;const row={engine,prefix,width};
  page.on('pageerror',e=>errors.push(e.message));page.on('websocket',()=>sockets++);page.on('request',r=>{if(r.isNavigationRequest()&&r.frame()===page.mainFrame())documents++;});
  try{await page.goto(base+prefix+'/?lang=fr');await page.waitForFunction(()=>document.querySelector('[data-live-transport]')?.getAttribute('data-live-transport')==='websocket');const first=Number(await page.locator('[data-live-head]').getAttribute('data-live-head')),before=sockets;
   const started=Date.now(),nextSocket=page.waitForEvent('websocket',{timeout:30000});const oldPid=site.pid;await stop();await start();await nextSocket;const newPid=site.pid;assert(oldPid>0&&newPid>0&&oldPid!==newPid);Object.assign(row,{oldPid,newPid});
   await page.waitForFunction(first=>Number(document.querySelector('[data-live-head]')?.getAttribute('data-live-head'))>=first+2&&document.querySelector('[data-live-transport]')?.getAttribute('data-live-transport')==='websocket',first,{timeout:30000});
   assert(sockets>before);assert.equal(documents,1);assert.deepEqual(errors,[]);Object.assign(row,{passed:true,documents,sockets,firstHead:first,lastHead:Number(await page.locator('[data-live-head]').getAttribute('data-live-head')),recoveryMs:Date.now()-started});await page.screenshot({path:`${out}/${engine}-${prefix?'sepolia':'mainnet'}.png`});
  }catch(e){Object.assign(row,{passed:false,error:e.stack,documents,sockets,errors});}finally{await context.close();}results.push(row);
 }}finally{await browser.close();}
}
const report={complete:true,passed:results.every(x=>x.passed),scope:'Restart of a separate test process; the public site is never touched',results};await writeFile(out+'/results.json',JSON.stringify(report,null,2));console.log(report);await stop();if(!report.passed)process.exitCode=1;
