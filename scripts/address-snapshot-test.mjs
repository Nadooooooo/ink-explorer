import './fixture-freshness.mjs';
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright-core';
import {mkdir,writeFile} from 'node:fs/promises';
import {ignoreDocumentRecord,simulateLive} from './fixture-live.mjs';

const base=process.env.BASE_URL||'http://127.0.0.1:4315',out=process.env.ADDRESS_OUTPUT||'reports/address-snapshots/browser';
const a='0x'+'a'.repeat(40),b='0x'+'b'.repeat(40),token='0x'+'c'.repeat(40),tx='0x'+'d'.repeat(64),results=[];
await mkdir(out,{recursive:true});
for(const engine of(process.env.ADDRESS_ENGINES||'chromium,firefox,webkit').split(',')){
 const browser=await({chromium,firefox,webkit})[engine].launch(engine==='chromium'?{args:['--no-sandbox']}:engine==='firefox'&&process.env.ADDRESS_FONT_MIN?{firefoxUserPrefs:{'font.minimum-size.x-western':Number(process.env.ADDRESS_FONT_MIN)}}:{});
 try{for(const prefix of['','/testnet'])for(const[width,locale]of process.env.ADDRESS_FONT_MIN?[[320,'fr']]:[[320,'en'],[768,'ar'],[1440,'fr']]){
  const context=await browser.newContext({viewport:{width,height:1000},colorScheme:width===320?'dark':'light'}),page=await context.newPage(),errors=[],held=[];
  const row={engine,prefix,width,locale,passed:false};
  let now=Date.now(),mode='fresh',bad='all',version=1,balance='1234567890123456789',counter='101';
  const calls={profile:0,counters:0,assets:0,activity:0,older:0,source:0};
  page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
  const headers=kind=>mode==='undated'&&(bad==='all'||bad===kind)?{'x-ink-data-status':'','x-ink-data-fetched-at':''}:{date:new Date(now).toUTCString(),'x-ink-data-status':mode==='stale'&&(bad==='all'||bad===kind)?'stale':'fresh','x-ink-data-fetched-at':new Date(now-((bad==='all'||bad===kind)?({old:180000,aging:85000,flight:20000}[mode]||0):0)).toISOString()};
  const data=(kind,id)=>kind==='profile'?{hash:mode==='wrong'?b:id,chain_id:mode==='wrong-chain'?1:prefix?763373:57073,is_contract:true,is_verified:true,name:id===a?'Account A':'Account B',exchange_rate:String(version*2)}:kind==='counters'?{transactions_count:counter,token_transfers_count:'23',gas_usage_count:'9007199254740993'}:[{token:{address_hash:token},value:'1'}];
  await ignoreDocumentRecord(context);
  await context.route('**/api/**',route=>{
   const url=new URL(route.request().url()),path=url.pathname.replace(/^\/testnet/,'');
   if(path.includes('/contract-info/pools/'))return route.fulfill({json:null});
   if(path.startsWith('/api/explorer/addresses/')){
    const kind=path.endsWith('/counters')?'counters':path.endsWith('/token-balances')?'assets':path.endsWith(a)||path.endsWith(b)?'profile':null;
    if(kind){
     calls[kind]++;const invalid=bad==='all'||bad===kind;
     if(mode==='hold'&&invalid){held.push(route);return;}
     let json=data(kind,path.includes(b)?b:a);
     if(mode==='malformed'&&invalid)json=kind==='assets'?{items:[null]}:[];
     return route.fulfill({status:mode==='error'&&invalid?503:200,headers:headers(kind),json:mode==='error'&&invalid?{error:'Data source unavailable'}:json});
    }
    // The account watches the node head, so its newest page may be read again; older pages may not.
    calls[url.search?'older':'activity']++;
    // A second page holds another transaction: the same one would be listed once.
    return route.fulfill({json:{items:[{hash:url.search?tx.slice(0,-1)+'7':tx,status:'ok',timestamp:'2026-10-01T12:00:00Z',from:{hash:a},to:{hash:b,name:'Destination'},block_number:100,value:'0',fee:{value:'1'},method:'transfer',transaction_types:['contract_call']}],next_page_params:url.search?null:{block_number:0,index:0}}});
   }
   if(path.startsWith('/api/explorer/smart-contracts/')){calls.source++;return route.fulfill({json:{name:'Source fixture',file_path:'Example.sol',source_code:'contract Example {}',abi:[]}});}
   return route.fulfill({status:503,json:{error:'Controlled unrelated source'}});
  });
  // Registered last: the node stream and the balance read at its head win over the catch-all above.
  const advance=await simulateLive(context,{base,prefix,now:()=>now,balance:()=>balance});
  const settle=async()=>{advance();await page.clock.runFor(600);now+=600;await page.waitForTimeout(100);};
  const tick=async ms=>{now+=ms;await page.clock.fastForward(ms);await page.waitForTimeout(50);await settle();};
  const metric=index=>page.locator('.address-summary .metric > strong').nth(index);
  const until=async(check,label,arg)=>{for(let turn=0;turn<30;turn++){if(await page.evaluate(check,arg))return;await settle();}throw new Error('Not reached: '+label+' '+JSON.stringify(await page.locator('.address-summary .metric > strong').allTextContents()));};
  const ready=async()=>until(()=>{const values=[...document.querySelectorAll('.address-summary .metric > strong')].map(e=>e.textContent);return values.length===3&&values[0].includes('ETH')&&!values.includes('N/A');},'a complete summary');
  // The balance comes from the node: an index failure must hide the indexed counts only.
  const indexUnavailable=async()=>until(()=>{const values=[...document.querySelectorAll('.address-summary .metric > strong')].map(e=>e.textContent);return values[0]?.includes('ETH')&&values.slice(1).every(value=>value==='N/A'||value==='');},'counts hidden beside a current balance');
  const unavailable=async()=>until(()=>{const values=[...document.querySelectorAll('.address-summary .metric > strong')].map(e=>e.textContent);return values.length===3&&values.every(value=>value==='N/A');},'a hidden summary');
  const choose=async value=>{const select=page.locator('.section-picker select');if(await select.isVisible())await select.selectOption(value);else await page.locator('.section-navigation .tabs').getByRole('button',{name:await select.locator(`option[value="${value}"]`).textContent(),exact:true}).click();};
  const retry=async()=>{mode='fresh';bad='all';await page.locator('.address-refresh-error button').click();await ready();};
  const hidden=async value=>page.evaluate(value=>{if(value)Object.defineProperty(document,'hidden',{configurable:true,value:true});else delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));},value);
  try{
   await page.clock.install({time:new Date(now)});
   await page.goto(`${base}${prefix}/address/${a}?lang=${locale}`,{waitUntil:'domcontentloaded'});await ready();await page.locator('.address-activity .tx-row').waitFor();
    await page.locator('.address-pagination button').click();await page.waitForFunction(()=>document.querySelectorAll('.address-activity .tx-row').length===2);assert.equal(calls.older,1);
    for(const invalid of ['error','stale','old','undated','malformed','wrong','wrong-chain']){
     mode=invalid;await tick(60001);
     // A profile of another account or chain is refused: the known name and its counts stay.
     if(invalid==='wrong'||invalid==='wrong-chain'){await page.locator('.address-refresh-error button').waitFor();assert.notEqual(await metric(1).textContent(),'N/A');assert((await metric(0).textContent()).includes('ETH'));}
     else await indexUnavailable();
     assert.equal(await page.locator('.detail-header h1').textContent(),'Account A');await retry();await page.locator('.address-refresh-error').waitFor({state:'detached'});
     assert.equal(calls.older,1,'Summary retry must preserve loaded activity');assert.equal(await page.locator('.address-activity .tx-row').count(),2);
    }
    // Independent failures never hide other healthy sources.
    for(const[kind,index]of[['profile',0],['counters',1],['assets',2]]){
     mode='error';bad=kind;await tick(60001);await page.locator('.address-refresh-error button').waitFor();
     const shown=(await page.locator('.address-summary .metric > strong').allTextContents()).map(value=>value!=='N/A');assert.deepEqual(shown,[0,1,2].map(i=>i===0||i!==index));
     const before={...calls};await retry();
     for(const other of ['profile','counters','assets'])if(other!==kind)assert.equal(calls[other],before[other],'Retry only failed resources');
    }
    bad='all';mode='aging';await tick(60001);await ready();const reads=()=>[calls.profile,calls.counters,calls.assets],before=reads();await tick(6001);await indexUnavailable();assert.deepEqual(reads(),before,'Expiration must not depend on a new request');
    
    await retry();mode='flight';await tick(60001);await ready();mode='hold';await tick(60001);assert(held.length);await tick(11001);await indexUnavailable();await retry();
    await choose('overview');
    const gas=await page.evaluate(locale=>new Intl.NumberFormat(locale).format(9007199254740993n),locale);assert((await page.locator('.address-facts').textContent()).includes(gas));
    await context.setOffline(true);await unavailable();assert(!(await page.locator('.address-facts').textContent()).includes(gas));await context.setOffline(false);await ready();
    await hidden(true);await unavailable();const paused={...calls};await tick(180001);assert.deepEqual(calls,paused);mode='hold';await hidden(false);await indexUnavailable();await hidden(true);mode='fresh';await hidden(false);await ready();
    await choose('contract');await page.locator('.source-file').first().waitFor();const sourceCalls=calls.source;await tick(60001);assert.equal(calls.source,sourceCalls);
    await choose('overview');
    balance='0';counter='0';await tick(60001);await until(()=>/^[0٠]\s*ETH$/.test(document.querySelector('.address-summary .metric > strong')?.textContent),'an exact zero');assert.notEqual(await metric(1).textContent(),'N/A');
    balance='1';counter='9007199254740993';await tick(60001);await until(()=>document.querySelector('.address-summary .metric > strong')?.textContent.includes('<'),'a balance below one unit');assert.equal((await metric(1).textContent()),gas);
    await page.locator('.address-summary .info-button').first().click();await page.locator('.info-floating').waitFor();assert((await page.locator('.info-floating').textContent()).includes(await page.evaluate(locale=>new Intl.NumberFormat(locale,{maximumFractionDigits:18}).format(1e-18),locale)));await page.keyboard.press('Escape');
    for(const invalid of ['',false,{},-1,9007199254740992]){balance=typeof invalid==='number'?'-1':invalid;counter=invalid;await tick(60001);await until(()=>[...document.querySelectorAll('.address-summary .metric > strong')].slice(0,2).every(e=>e.textContent==='N/A'),'refused values');}
    balance='1234567890123456789';counter='101';await tick(60001);await ready();
    await page.locator('.address-summary .info-button').first().click();await page.locator('.info-floating').waitFor();await page.screenshot({path:`${out}/${engine}-${prefix?'sepolia':'mainnet'}-${width}-help.png`});await page.keyboard.press('Escape');
    mode='hold';await tick(60001);const cancelled=[...held];mode='fresh';await page.evaluate(({prefix,id,locale})=>{history.pushState({},'',prefix+'/address/'+id+'?lang='+locale);dispatchEvent(new PopStateEvent('popstate'));},{prefix,id:b,locale});
    await page.waitForFunction(()=>document.querySelector('.detail-header h1')?.textContent==='Account B');await ready();
    for(const route of cancelled)await route.fulfill({headers:headers('profile'),json:data('profile',a)}).catch(()=>{});
    await page.waitForTimeout(100);assert.equal(await page.locator('.detail-header h1').textContent(),'Account B');
    const geometry=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth-innerWidth,clipped:[...document.querySelectorAll('.address-summary .metric > strong,.address-summary .metric-top > span,.address-summary .info-visible-label')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.textContent)}));
    assert(geometry.overflow<=1);assert.deepEqual(geometry.clipped,[]);row.geometry=geometry;
   assert.deepEqual(errors,[]);row.passed=true;row.calls={...calls};await page.screenshot({path:`${out}/${engine}-${prefix?'sepolia':'mainnet'}-${width}.png`});
  }catch(error){row.error=error.stack;await page.screenshot({path:`${out}/failure-${engine}-${prefix?'sepolia':'mainnet'}-${width}.png`}).catch(()=>{});}
  finally{for(const route of held)await route.abort().catch(()=>{});await context.close();}
  results.push(row);console.log(JSON.stringify(row));await writeFile(`${out}/results.json`,JSON.stringify({base,complete:false,results},null,2));
 }}finally{await browser.close();}
}
await writeFile(`${out}/results.json`,JSON.stringify({base,complete:true,passed:results.every(row=>row.passed),mockedApi:true,physicalDeviceTest:false,results},null,2));
if(results.some(row=>!row.passed))process.exitCode=1;
