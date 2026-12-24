// A source that refuses two reads must cost the reader nothing but a wait: the
// page tells it once, keeps the message still, and fills in without a click.
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright-core';
import {ignoreDocumentRecord} from './fixture-live.mjs';
import {indexClosed} from './index-closed.mjs';

const base=process.env.BASE_URL||'http://127.0.0.1:4297';
const read=async path=>(await fetch(base+path)).json();
// Two of these lists are the index's. While it is closed, their page recovers to that stated condition: it must
// leave the outage message for it by itself, as the others leave it for their rows.
const closed=await indexClosed(base);
const [overview,tokens]=await Promise.all([read('/api/overview'),read('/api/explorer/tokens')]);
const token=tokens.items[0].address_hash,height=overview.blocks[0].height;
// Far from the live stream, which would fill the page without the index.
const tx=(await read(`/api/explorer/blocks/${height-5000}/transactions`)).items.find(item=>item.method).hash;
const pages=[
  ['token',`/token/${token}`,`/api/explorer/tokens/${token}`],
  ['token tab',`/token/${token}?tab=transfers`,`/api/explorer/tokens/${token}/transfers`],
  ['address',`/address/${token}`,`/api/explorer/addresses/${token}`],
  ['address tab',`/address/${token}?tab=logs`,`/api/explorer/addresses/${token}/logs`],
  ['address assets',`/address/${token}?tab=tokens`,`/api/explorer/addresses/${token}/tokens`],
  ['block',`/block/${height}`,`/api/explorer/blocks/${height}`],
  ['transaction',`/tx/${tx}`,`/api/explorer/transactions/${tx}`],
  ['transaction tab',`/tx/${tx}?tab=logs`,`/api/explorer/transactions/${tx}/logs`],
  ['search','/search?q=WETH','/api/search'],
  ['filtered list','/txs?activity=filtered&transaction_types=ERC-20','/api/v1/transactions'],
  ['tokens','/tokens','/api/explorer/tokens'],
  ['contracts','/contracts','/api/explorer/smart-contracts'],
  ['holders',`/token/${token}?tab=holders`,`/api/explorer/tokens/${token}/holders`,true],
  ['batches','/batches','/api/explorer/optimism/batches',true],
  ['charts','/analytics','/api/stats/lines'],
  ['chart','/stats/newTxns','/api/stats/lines/newTxns'],
  ['pools','/pools','/api/contract-info/pools'],
];
const engines=Object.entries({chromium,firefox,webkit}).filter(([name])=>!process.env.ENGINE||process.env.ENGINE===name);
let failed=0;
for(const [engine,launcher] of engines){
  const browser=await launcher.launch(engine==='chromium'?{args:['--no-sandbox']}:{});
  const check=async([name,path,api,indexOnly])=>{
    const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage(),reads=[];
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    try{
      await ignoreDocumentRecord(page);
      await page.route(url=>url.pathname.toLowerCase()===api.toLowerCase(),route=>{
        reads.push(Date.now());
        return Date.now()-reads[0]<8000?route.fulfill({status:503,contentType:'application/json',body:'{"error":"Data source unavailable"}'}):route.continue();
      });
      await page.goto(base+path);await page.waitForSelector('#ink-startup',{state:'detached',timeout:20000});
      const told=page.locator('main :is(.error-state,.resource-error,.chart-error)').first();
      await told.waitFor({timeout:15000});
      // Opening the page may start the same read twice. After that, one follows by itself,
      // and the message never leaves in between.
      await page.waitForTimeout(1500);
      const before=reads.length;
      await page.evaluate(()=>{window.blinks=0;new MutationObserver(()=>{if(!document.querySelector('main :is(.error-state,.resource-error,.chart-error)'))window.blinks++;}).observe(document.querySelector('main'),{childList:true,subtree:true});});
      for(let i=0;i<70&&reads.length===before;i++)await page.waitForTimeout(100);
      await page.waitForTimeout(700);
      assert.equal(reads.length,before+1,'one more read');
      assert.ok(reads.at(-1)-reads.at(-2)>=4500,`next read after ${reads.at(-1)-reads.at(-2)} ms`);
      assert.equal(await page.evaluate(()=>window.blinks),0,'the message blinked between two reads');
      const waits=closed&&indexOnly;
      await page.waitForFunction(selector=>!document.querySelector(selector),waits?'main :is(.error-state:not(.index-closed),.resource-error,.chart-error)':'main :is(.error-state,.resource-error,.chart-error)',{timeout:45000});
      if(waits)assert.ok(await page.locator('main .error-state.index-closed').count(),'the closed index is named');
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({engine,name,passed:true,...(waits?{indexClosed:true}:{}),reads:reads.map(at=>at-reads[0])}));
    }catch(error){failed++;console.log(JSON.stringify({engine,name,passed:false,reads:reads.map(at=>at-reads[0]),error:error.message.split('\n')[0]}));}
    finally{await context.close();}
  };
  const queue=[...pages];
  await Promise.all(Array.from({length:4},async()=>{for(let item;(item=queue.shift());)await check(item);}));
  // A missing record is a fact: it is read once.
  const page=await browser.newPage();let missing=0;const absent='0x'+'0'.repeat(63)+'1';
  await ignoreDocumentRecord(page);
  await page.route(url=>url.pathname===`/api/explorer/blocks/${absent}`,route=>{missing++;return route.fulfill({status:404,contentType:'application/json',body:'{"error":"Not found"}'});});
  await page.goto(`${base}/block/${absent}`);await page.locator('.record-missing').waitFor({timeout:20000});await page.waitForTimeout(6500);
  const once=missing===1;if(!once)failed++;
  console.log(JSON.stringify({engine,name:'missing record',passed:once,reads:missing}));
  await browser.close();
}
assert.equal(failed,0,`${failed} pages did not recover`);
