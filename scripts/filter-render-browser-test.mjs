// Every filter a reader can choose must draw its real rows: an unexpected value
// in one record must never replace the page with an error.
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright-core';
import {indexClosed} from './index-closed.mjs';

const base=process.env.BASE_URL||'http://127.0.0.1:4297';
const activity=['','COIN_TRANSFER','CONTRACT_INTERACTION','CONTRACT_CREATION','ERC-20','ERC-721','ERC-1155'];
const paths=['','/testnet'].flatMap(prefix=>[
  ...activity.flatMap(type=>['','success','failed'].map(status=>`${prefix}/txs?activity=filtered${type&&`&transaction_types=${type}`}${status&&`&status=${status}`}`)),
  ...['ERC-20','ERC-721','ERC-1155'].map(type=>`${prefix}/token-transfers?activity=filtered&transaction_types=${type}`),
  ...['','ERC-20','ERC-721','ERC-1155'].map(type=>`${prefix}/tokens${type&&`?type=${type}`}`),
  `${prefix}/blocks`,`${prefix}/blocks?type=reorg`,`${prefix}/contracts`,
]);
// A list that is the index's says so while the index is closed. That is a stated condition, counted apart;
// said while the index answers, it is a failure.
const closed={'':await indexClosed(base),'/testnet':await indexClosed(base+'/testnet')};
let failed=0;
for(const [engine,launcher] of Object.entries({chromium,firefox,webkit})){
  if(process.env.ENGINE&&process.env.ENGINE!==engine)continue;
  const browser=await launcher.launch(engine==='chromium'?{args:['--no-sandbox']}:{}),queue=[...paths],counts={};
  await Promise.all(Array.from({length:2},async()=>{for(let path;(path=queue.shift());){
    const page=await browser.newPage({viewport:{width:390,height:844}}),crashes=[];
    page.on('console',entry=>{if(/Page unavailable|TypeError/.test(entry.text()))crashes.push(entry.text().slice(0,160));});
    try{
      await page.goto(base+path);await page.waitForSelector('#ink-startup',{state:'detached',timeout:20000});
      // The answer is known once a row, an empty list, a note or a refusal is drawn.
      const state=await page.waitForFunction(()=>{
        const main=document.querySelector('main'),rows=[...main.querySelectorAll('.tx-row,.block-row,.generic-row,.token-row,.contract-card,tbody tr')].filter(row=>!row.closest('[aria-hidden="true"]')&&!/placeholder|skeleton/.test(row.className));
        return rows.length?`rows ${rows.length}`:main.querySelector('.error-state.index-closed')?'closed':main.querySelector('.error-state,.resource-error')?'refused':main.querySelector('.empty,.filtered-semantic-note')?'empty':null;
      },null,{timeout:45000}).then(handle=>handle.jsonValue());
      assert.deepEqual(crashes,[]);
      assert.notEqual(state,'refused','the page shows a refusal');
      assert.ok(state!=='closed'||closed[path.startsWith('/testnet')?'/testnet':''],'the page says the index is closed while it answers');
      counts[state.split(' ')[0]]=(counts[state.split(' ')[0]]||0)+1;
      if(process.env.VERBOSE)console.log(engine,path,state);
    }catch(error){failed++;console.log(JSON.stringify({engine,path,passed:false,crashes,error:error.message.split('\n')[0]}));}
    finally{await page.close();}
  }}));
  console.log(JSON.stringify({engine,pages:paths.length,...counts}));
  await browser.close();
}
assert.equal(failed,0,`${failed} pages failed`);
