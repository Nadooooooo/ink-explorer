import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright-core';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
const base=process.env.BASE_URL||'http://127.0.0.1:4325',output=process.env.TOKEN_FILTER_BROWSER_OUTPUT||'reports/token-filter/browser';
await mkdir(output,{recursive:true});const results=[];
for(const [engine,launcher] of [['chromium',chromium],['webkit',webkit]]){
 const browser=await launcher.launch(engine==='chromium'?{args:['--no-sandbox']}:{});
 try{for(const prefix of ['','/testnet'])for(const [index,type] of ['ERC-20','ERC-721','ERC-1155'].entries()){
  const width=(engine==='chromium')===(index===0)?1440:320,page=await browser.newPage({viewport:{width,height:900},colorScheme:width===320?'light':'dark'}),row={engine,prefix,type,width,passed:false},errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(65000);
  try{
   const endpoint=prefix+'/api/v1/transactions',fetching=page.waitForResponse(r=>new URL(r.url()).pathname===endpoint);
   await page.goto(base+prefix+'/txs?'+new URLSearchParams({transaction_types:type,age_to:'2026-10-22T08:00:00Z',lang:'fr'}),{waitUntil:'domcontentloaded'});
   const response=await fetching;assert.equal(response.status(),200);const body=await response.json();assert(body.items.length>0||body.next_page_params);assert.equal(body.meta.chainId,prefix?763373:57073);const expected=JSON.parse(await readFile('scripts/fixtures/filtered-pages.json','utf8'))[`${prefix?763373:57073}-${type}`];
   // The reference rows came from the index in one page. A page now holds at most 25 rows, and the node
   // stops a long search with a shorter page and a cursor: together the pages must give the same rows.
   const rows=body.items.map(x=>x.hash);let next=body.next_page_params;
   for(let read=0;rows.length<expected.hashes.length&&next&&read<30;read++){
    const answer=await fetch(base+endpoint+'?'+new URLSearchParams({transaction_types:type,age_to:'2026-10-22T08:00:00Z',...next}));assert.equal(answer.status,200);
    const following=await answer.json();rows.push(...following.items.map(x=>x.hash));next=following.next_page_params;
   }
   assert.deepEqual(rows.slice(0,expected.hashes.length),expected.hashes);
   await page.locator('.filtered-activity .table-shell[aria-busy="false"]').waitFor();
   const hashes=await page.locator('.filtered-activity .tx-primary a[href*="/tx/"]').evaluateAll(nodes=>nodes.map(node=>new URL(node.href).pathname.split('/').at(-1)));
   assert.deepEqual(hashes,body.items.map(x=>x.hash));assert.equal(new Set(hashes).size,hashes.length);
   assert.equal(await page.locator('main [role="alert"]').count(),0);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
   const dl=page.waitForEvent('download');await page.locator('.filtered-activity .table-toolbar button').filter({hasText:'CSV'}).click();const csv=await readFile(await(await dl).path(),'utf8');assert.equal(csv.trim().split(/\r?\n/).length,body.items.length+1);for(const hash of hashes)assert(csv.includes(hash));
   await page.screenshot({path:`${output}/${engine}-${prefix?'sepolia':'mainnet'}-${type}-${width}.png`});
   if(hashes.length){await page.locator('.filtered-activity .tx-primary a[href*="/tx/"]').first().click();await page.waitForURL(url=>url.pathname===prefix+'/tx/'+hashes[0]);await page.locator('.detail-header').waitFor();}assert.deepEqual(errors,[]);
   row.rows=hashes.length;row.csvVerified=true;row.passed=true;
  }catch(error){row.error=error.stack;await page.screenshot({path:`${output}/failure-${engine}-${prefix?'sepolia':'mainnet'}-${type}.png`}).catch(()=>{});}
  results.push(row);console.log(JSON.stringify(row));await page.close();await writeFile(output+'/results.json',JSON.stringify({base,complete:false,results},null,2));
 }}finally{await browser.close();}
}
await writeFile(output+'/results.json',JSON.stringify({base,complete:true,passed:results.every(x=>x.passed),realApi:true,physicalDeviceTest:false,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
