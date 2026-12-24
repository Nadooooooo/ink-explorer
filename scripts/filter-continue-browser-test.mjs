// A rare filtered result: the page walks through a few empty stretches by
// itself, keeps "Previous" for pages the reader saw, and then asks to continue.
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright-core';

const base=process.env.BASE_URL||'http://127.0.0.1:4297';
const sample=(await (await fetch(base+'/api/v1/transactions?transaction_types=CONTRACT_INTERACTION')).json()).items;
assert.ok(sample.length>=2,'a sample of real rows');
let failed=0;
for(const [engine,launcher] of Object.entries({chromium,firefox,webkit})){
  if(process.env.ENGINE&&process.env.ENGINE!==engine)continue;
  const browser=await launcher.launch(engine==='chromium'?{args:['--no-sandbox']}:{});
  for(const [name,emptyStretches,expected,reach] of [['found after three empty stretches',3,'rows'],['still nothing after the automatic walk',9,'continue'],['says how far back it looked',9,'continue',true]]){
    const page=await browser.newPage({viewport:{width:390,height:844}}),reads=[];
    try{
      await page.route(url=>url.pathname==='/api/v1/transactions',route=>{
        const cursor=new URL(route.request().url()).searchParams.get('cursor'),index=cursor?Number(cursor.slice(1)):0;reads.push(index);
        const json=index<emptyStretches?{items:[],next_page_params:{cursor:'c'+(index+1)},...(reach?{searched_to_block:63975563-index*1000}:{})}:{items:sample.slice(0,2),next_page_params:{cursor:'c'+(index+1)}};
        // Later stretches answer slowly, as the real ten-second walks do, so the progress line can be read.
        return (reach&&index?new Promise(resolve=>setTimeout(resolve,700)):Promise.resolve()).then(()=>route.fulfill({json}));
      });
      await page.goto(`${base}/txs?activity=filtered&transaction_types=CONTRACT_CREATION&status=failed&lang=fr`);
      await page.waitForSelector('#ink-startup',{state:'detached'});
      if(expected==='rows'){
        await page.locator('.filtered-activity .tx-row').first().waitFor({timeout:20000});
        assert.deepEqual(reads,[0,1,2,3]);
        assert.equal(await page.locator('.filtered-activity .ledger-pagination-footer span').first().innerText(),'Page 1');
        assert.equal(await page.locator('.filtered-activity .empty').count(),0);
        // Next page: one ordinary read, and Previous comes back to these rows, not to an empty stretch.
        await page.locator('.filtered-activity .table-toolbar button[aria-label]').last().click();await page.waitForFunction(()=>!document.querySelector('.filtered-activity [aria-busy="true"]'));
        assert.equal(reads.at(-1),4);
      }else{
        // While it walks, the page says how far back it has looked so far. French puts a no-break space before the semicolon.
        if(reach)await page.waitForFunction(()=>/jusqu’au bloc 63\D975\D563 pour l’instant/.test(document.querySelector('.filtered-activity .filtered-walk')?.textContent||''),null,{timeout:20000});
        await page.waitForFunction(pattern=>new RegExp(pattern).test(document.querySelector('.filtered-activity .empty')?.textContent||''),reach?'jusqu’au bloc 63\\D971\\D563\\s; continuez':'suivante',{timeout:20000});
        assert.deepEqual(reads,[0,1,2,3,4],'four automatic stretches, then the reader decides');
        assert.equal(await page.locator('.filtered-activity .filtered-walk').count(),0,'the progress line leaves with the answer');
      }
      console.log(JSON.stringify({engine,name,passed:true,reads}));
    }catch(error){failed++;console.log(JSON.stringify({engine,name,passed:false,reads,error:error.message.split('\n')[0]}));}
    finally{await page.close();}
  }
  await browser.close();
}
assert.equal(failed,0);
