// Opens a wide sample of real records, as they are today. No page may crash,
// leave an empty body, or print a raw programming value.
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright-core';
import {indexClosed} from './index-closed.mjs';

const base=process.env.BASE_URL||'http://127.0.0.1:4297',size=Number(process.env.SAMPLE||12);
const read=async path=>{for(let i=0;i<3;i++){const response=await fetch(base+path).catch(()=>null);if(response?.ok)return response.json();await new Promise(done=>setTimeout(done,3000));}return {items:[]};};
// Spread over the whole answer: neighbours look alike.
const spread=(items,count=size)=>items.length<=count?items:Array.from({length:count},(_,index)=>items[Math.floor(index*items.length/count)]);
const hash=value=>typeof value==='string'?value:value?.hash;
const paths=new Set();
for(const prefix of (process.env.NETWORKS??',/testnet').split(',')){
  const api=prefix+'/api',add=path=>paths.add(prefix+path);
  const activity=[];
  for(const type of ['COIN_TRANSFER','CONTRACT_INTERACTION','CONTRACT_CREATION','ERC-20','ERC-721','ERC-1155']){
    const {items=[]}=await read(`${api}/v1/transactions?transaction_types=${type}`);activity.push(...spread(items,Math.ceil(size/2)));
  }
  activity.push(...spread((await read(`${api}/v1/transactions?status=failed`)).items||[],Math.ceil(size/2)));
  for(const row of activity){add(`/tx/${row.hash}`);}
  for(const row of spread(activity,size)){for(const tab of ['transfers','internal','logs','state','trace'])add(`/tx/${row.hash}?tab=${tab}`);
    add(`/address/${hash(row.from)}`);const to=hash(row.to||row.created_contract);if(to)add(`/address/${to}`);}
  const account=hash(activity[0]?.from),contract=hash(activity.find(row=>row.to?.is_contract)?.to);
  for(const tab of ['transactions','history','userops','approvals','tokens','nft','token-transfers','internal-transactions','logs'])if(account)add(`/address/${account}?tab=${tab}`);
  for(const tab of ['contract','read','write','logs'])if(contract)add(`/address/${contract}?tab=${tab}`);
  for(const type of ['ERC-20','ERC-721','ERC-1155']){
    const tokens=spread((await read(`${api}/explorer/tokens?type=${type}`)).items||[],size);
    for(const token of tokens)add(`/token/${token.address_hash}`);
    if(tokens[0])for(const tab of ['transfers','holders','instances','contract'])add(`/token/${tokens[0].address_hash}?tab=${tab}`);
    if(type!=='ERC-20')for(const token of tokens.slice(0,4))for(const item of ((await read(`${api}/explorer/tokens/${token.address_hash}/instances`)).items||[]).slice(0,2))add(`/token/${token.address_hash}/instance/${item.id}`);
  }
  if(!prefix){
    for(const pool of spread((await read(`${api}/contract-info/pools`)).items||[]))add(`/pools/${pool.pool_id}`);
    for(const chart of spread(((await read(`${api}/stats/lines`)).sections||[]).flatMap(section=>section.charts),size))add(`/stats/${chart.id}`);
  }
  for(const block of spread((await read(`${api}/explorer/blocks`)).items||[],4)){add(`/block/${block.height}`);add(`/block/${block.height}?tab=transactions`);}
  for(const op of spread((await read(`${api}/explorer/proxy/account-abstraction/operations`)).items||[],4))if(op.hash)add(`/op/${op.hash}`);
  for(const batch of spread((await read(`${api}/explorer/optimism/batches`)).items||[],3))add(`/batches/${batch.number??batch.internal_id}`);
  for(const path of ['/batches','/dispute-games','/deposits','/withdrawals','/internal-txs','/token-transfers','/accounts','/ops','/contracts','/pools','/tokens','/blocks','/txs','/gas-tracker','/analytics','/network','/advanced','/developers','/apps','/usage','/name-services','/search?q=ink'])add(path);
}
// A section of the closed index says so: a stated condition, counted apart. Said while the index answers, it is a failure.
const closed={'':await indexClosed(base),'/testnet':await indexClosed(base+'/testnet')};
let failed=0;
for(const [engine,launcher] of Object.entries({chromium,firefox,webkit})){
  if((process.env.ENGINE||'chromium')!==engine)continue;
  const browser=await launcher.launch(engine==='chromium'?{args:['--no-sandbox']}:{}),queue=[...paths],counts={passed:0,indexClosed:0,unavailable:[]};
  const visit=async(workers,slow)=>Promise.all(Array.from({length:workers},async()=>{for(let path;(path=queue.shift());){
    const context=await browser.newContext({viewport:{width:390,height:844},locale:'fr-FR'}),page=await context.newPage(),crashes=[];
    page.on('console',entry=>{if(/Page unavailable|TypeError|RangeError|ReferenceError|Minified React/.test(entry.text()))crashes.push(entry.text().slice(0,200));});
    page.on('pageerror',error=>{if(!/access control checks/.test(error.message))crashes.push(error.message.slice(0,200));});
    try{
      await page.goto(base+path,{timeout:45000});await page.waitForSelector('#ink-startup',{state:'detached',timeout:20000});
      await page.waitForFunction(()=>!document.querySelector('main .loading,main .record-arrival-loading,main .ledger-skeleton'),null,{timeout:45000});
      await page.waitForTimeout(400);
      // On the quiet visit, the page must recover by itself from a source still busy with this crawl.
      if(slow)await page.waitForFunction(()=>!document.querySelector('main .error-state:not(.record-missing):not(.index-closed),main .resource-error'),null,{timeout:80000}).catch(()=>{});
      const state=await page.evaluate(()=>{
        const main=document.querySelector('main'),copy=main.cloneNode(true);
        // Source code, calldata and JSON may hold any word.
        if(/\/developers$/.test(location.pathname))copy.querySelectorAll('p,li,td').forEach(node=>node.remove());
        copy.querySelectorAll('pre,code,textarea,.mono,input,bdi').forEach(node=>node.remove());
        const text=copy.textContent;
        return {length:main.innerText.trim().length,raw:text.match(/\bNaN\b|\bundefined\b|\[object |Invalid Date|\bInfinity\b|(?:^|\s)null(?:\s|$)/)?.[0],
          refused:!!main.querySelector('.error-state:not(.record-missing):not(.index-closed),.resource-error'),closed:!!main.querySelector('.error-state.index-closed'),overflow:document.documentElement.scrollWidth>innerWidth+1};
      });
      assert.deepEqual(crashes,[]);assert.ok(state.length>40,'the page is empty');assert.equal(state.raw,undefined,`raw value ${state.raw}`);assert.equal(state.overflow,false,'the page is wider than the screen');
      assert.ok(!state.closed||closed[path.startsWith('/testnet')?'/testnet':''],'the page says the index is closed while it answers');
      if(state.refused)(slow?counts.unavailable:busy).push(path);else counts[state.closed?'indexClosed':'passed']++;
    }catch(error){failed++;console.log(JSON.stringify({engine,path,crashes,error:error.message.split('\n')[0]}));}
    finally{await context.close();}
  }}));
  // This crawl asks more than any visitor: a refused page gets a second, quiet visit.
  const busy=[];await visit(3,false);counts.busy=busy.length;queue.push(...busy);await visit(1,true);failed+=counts.unavailable.length;
  console.log(JSON.stringify({engine,pages:paths.size,...counts}));
  await browser.close();
}
assert.equal(failed,0,`${failed} pages failed`);
