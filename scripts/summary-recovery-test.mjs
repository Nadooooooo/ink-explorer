import './fixture-freshness.mjs';
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright-core';
import {mkdir,writeFile} from 'node:fs/promises';
const base=process.env.BASE_URL||'http://127.0.0.1:4310',out=process.env.SUMMARY_OUTPUT||'reports/ledger-polish/browser';
await mkdir(out,{recursive:true});const results=[];
for(const [engine,launcher]of Object.entries({chromium,firefox,webkit}).filter(([name])=>!process.env.SUMMARY_ENGINES || process.env.SUMMARY_ENGINES.split(',').includes(name))){
 const browser=await launcher.launch(engine==='chromium'?{args:['--no-sandbox']}:{});
 try{for(const prefix of ['','/testnet'])for(const [width,locale]of [[320,'fr'],[1440,'ar']]){
  const context=await browser.newContext({viewport:{width,height:950},colorScheme:width===320?'light':'dark'}),page=await context.newPage(),row={engine,prefix,width,locale,passed:false},errors=[];
  page.on('pageerror',e=>errors.push(e.message));let mode='ok',hits=0,socket,offline=false,gasWei='1000903',sequence=0;
  const chainId=prefix?763373:57073;
  const counter=(id,units,value)=>({id,title:{newTxns24h:'Transactions (24h)',txnsFee24h:'Transaction fees · 24h',averageTxnFee24h:'Avg. tx fee · 24h'}[id],description:'Fixture',units:units||undefined,value});
  const frame=()=>({type:'snapshot',protocol:'ink-observer.live.v1',sequence:++sequence,sentAt:new Date().toISOString(),network:{chainId,expectedChainId:chainId,head:123,online:!offline,synced:!offline,stale:offline,gasPriceWei:gasWei},blocks:[],transactions:[],block:null});
  await context.route('**/api/live/config',r=>r.fulfill({json:{url:base.replace(/^http/,'ws')+prefix+'/api/live'}}));
  await context.route('**/api/live/snapshot',r=>r.fulfill({json:frame()}));
  await context.routeWebSocket(/\/api\/live$/,ws=>{socket=ws;ws.send(JSON.stringify(frame()));});
  await context.route('**/api/explorer/transactions*',r=>r.fulfill({json:{items:[],next_page_params:null}}));
  await context.route('**/api/stats/counters',r=>{
   hits++;if(mode==='error')return r.fulfill({status:503,json:{error:'Data source unavailable'}});
   if(mode==='invalid')return r.fulfill({json:{counters:{}}});
   return r.fulfill({json:{counters:mode==='missing'?[counter('newTxns24h',null,'bad')]:[counter('newTxns24h',null,'42'),counter('txnsFee24h','ETH',mode==='zero'?'0':'0.1417'),counter('averageTxnFee24h','ETH',mode==='zero'?'0':'0.000000307')]}});
  });
  // The 24-hour count comes from the node stream (rolling-count-browser-test); the two indexed figures are checked here.
  const values=()=>page.locator('.transaction-summary .metric:not([data-counter]) > strong').allTextContents();
  const missing=()=>page.waitForFunction(()=>[...document.querySelectorAll('.transaction-summary .metric:not([data-counter]) > strong')].length===2&&[...document.querySelectorAll('.transaction-summary .metric:not([data-counter]) > strong')].every(e=>e.textContent==='N/A'));
  try{
   await page.clock.install();await page.goto(base+prefix+'/txs?lang='+locale,{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>document.querySelector('.transaction-summary')?.getAttribute('aria-busy')==='false'&&document.querySelector('.transaction-summary .metric:not([data-counter]) > strong')?.textContent!=='N/A');
   assert.equal((await values()).length,2);assert((await values()).every(x=>x!=='N/A'));
   const gas=page.locator('.utility-market a[href*="gas-tracker"] span');await gas.waitFor({state:'attached'});
   // Locale-specific punctuation is expected; the exact title keeps all digits.
   const gasText=await gas.textContent();assert(gasText.includes('Gwei'));assert.notEqual(gasText,await gas.getAttribute('title'));assert((await gas.getAttribute('title')).length>gasText.length);
   mode='error';await page.clock.fastForward(31000);await page.locator('.summary-retry').waitFor();await missing();
   const retry=page.locator('.summary-retry'),box=await retry.boundingBox();assert(box.width>=44&&box.height>=44);
   assert.equal(await page.locator('.transaction-summary strong[title]').count(),0);
   await page.screenshot({path:`${out}/${engine}-${prefix?'sepolia':'mainnet'}-${width}-unavailable.png`});
   mode='zero';await retry.click();await page.waitForFunction(()=>!document.querySelector('.summary-retry')&&document.querySelector('.transaction-summary')?.getAttribute('aria-busy')==='false');
   assert((await values()).every(x=>!x.includes('N/A')));assert((await values()).every(x=>/[0٠]/.test(x)));
   mode='invalid';await page.clock.fastForward(31000);await page.locator('.summary-retry').waitFor();await missing();
   mode='missing';await page.locator('.summary-retry').click();await page.waitForFunction(()=>!document.querySelector('.summary-retry')&&document.querySelector('.transaction-summary')?.getAttribute('aria-busy')==='false');await missing();assert.equal(await page.locator('.summary-retry').count(),0);
   mode='ok';await page.clock.fastForward(31000);await page.waitForFunction(()=>document.querySelector('.transaction-summary')?.getAttribute('aria-busy')==='false'&&document.querySelector('.transaction-summary .metric:not([data-counter]) > strong')?.textContent!=='N/A');
   offline=true;socket.send(JSON.stringify(frame()));await page.waitForFunction(()=>document.querySelector('.utility-market a[href*="gas-tracker"] span')?.textContent==='N/A');assert.equal(await gas.getAttribute('title'),null);
   offline=false;gasWei='-1';socket.send(JSON.stringify(frame()));await page.waitForTimeout(100);assert.equal(await gas.textContent(),'N/A');assert.equal(await gas.getAttribute('title'),null);
   gasWei='1';socket.send(JSON.stringify(frame()));await page.waitForFunction(()=>document.querySelector('.utility-market a[href*="gas-tracker"] span')?.textContent!=='N/A');assert((await gas.textContent()).includes('Gwei'));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);assert.deepEqual(errors,[]);
   await page.screenshot({path:`${out}/${engine}-${prefix?'sepolia':'mainnet'}-${width}.png`});Object.assign(row,{passed:true,hits,checks:['failed refresh clears values and exact titles','one-touch retry','zero stays zero','invalid response and missing counters','automatic recovery','concise gas and offline N/A','mobile and RTL overflow']});
  }catch(e){row.error=e.stack;}finally{await context.close();}
  results.push(row);console.log(JSON.stringify(row));await writeFile(out+'/results.json',JSON.stringify({base,complete:false,results},null,2));
 }}finally{await browser.close();}
}
await writeFile(out+'/results.json',JSON.stringify({base,complete:true,passed:results.every(x=>x.passed),physicalDeviceTest:false,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
