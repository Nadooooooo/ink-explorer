// The status of a record's document, and the language of every document of the API server (issue #1).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('./')&&c.parentURL?.includes('/src/')&&!/\.[a-z]+$/.test(s))return n(s+'.ts',c);throw e;}}});
const {handleRequest}=await import('../cloudflare/worker.mjs');
const {startupShell}=await import('../server/startup-shell.mjs');
const {renderPage}=await import('../server/page-document.mjs');
const {explorerPageMetadata}=await import('../src/page-metadata.ts');
const {message,formatMessage,locales}=await import('../src/i18n.ts');
const {validRecordArrival}=await import('../src/record-arrival.ts');
const address='0x'+'c'.repeat(40);
const template='<!doctype html><html lang="en"><head><title>Ink Explorer</title><meta name="description" content="Explorer" /></head><body><div id="root">'+startupShell()+'</div></body></html>';
const env={PUBLIC_URL:'https://inkexplorer.xyz',API_ORIGIN:'https://records.example',ORIGIN_TOKEN:'secret',ASSETS:{async fetch(r){const path=new URL(r.url).pathname,m=path.match(/^\/snapshots\/records\/(\w+)-(mainnet|sepolia)-(\w+)\.json$/);return path==='/index.html'?new Response(template):m?Response.json({kind:m[1],network:m[2],language:m[3],styles:[],html:'<main id="main-content" tabindex="-1" data-record-shell=""></main>'}):new Response('',{status:404});}}};
async function document(path,answer){const saved=globalThis.fetch;globalThis.fetch=async()=>answer();try{const r=await handleRequest(new Request('https://inkexplorer.xyz'+path),env);return {status:r.status,headers:r.headers,html:await r.text()};}finally{globalThis.fetch=saved;}}
const closed=reason=>()=>Response.json({error:'indexUnavailable',reason},{status:503});

test('a lasting closure is a complete page that says so, in every language',async()=>{
  for(const lang of locales)for(const kind of ['address','token']){
    const page=await document(`/${kind}/${address}?lang=${lang}`,closed('challenge'));
    assert.equal(page.status,200);assert.equal(page.headers.get('retry-after'),null);assert.equal(page.headers.get('cache-control'),'no-store');assert.match(page.headers.get('x-robots-tag'),/^index/);
    const text=message(lang,'indexUnavailable');assert.notEqual(text,'indexUnavailable');assert(page.html.includes(text.replaceAll("'",'&#39;')),lang);
    const handed=JSON.parse(page.html.match(/id="ink-initial-record"[^>]*>([^<]+)</)[1]);assert(validRecordArrival(handed,kind,address,57073));
  }
});
test('a short refusal asks the crawler back; a missing record is a 404',async()=>{
  for(const answer of [closed('busy'),()=>Response.json({error:'nodeUnavailable'},{status:503,headers:{'retry-after':'3'}}),()=>{throw new Error('down');}]){
    const page=await document('/address/'+address,answer);assert.equal(page.status,503);assert.equal(page.headers.get('retry-after'),'3');assert.equal(page.headers.get('cache-control'),'no-store');
  }
  const page=await document('/token/'+address,()=>Response.json({error:'Not found'},{status:404}));
  assert.equal(page.status,404);assert.match(page.headers.get('x-robots-tag'),/noindex/);assert(!page.html.includes('ink-initial-record'));assert(page.html.includes('Ink Mainnet'));
  // The page says what the header says, and tells the browser that only this address is concerned.
  assert.match(page.html,/<meta name="robots" content="noindex,follow"/);assert(page.html.includes('data-robots-policy="missing-record"'));
});
const fresh=value=>()=>Response.json(value,{headers:{'x-ink-data-status':'fresh','x-ink-data-fetched-at':new Date().toISOString()}});
const titleOf=html=>html.match(/<title>([^<]*)</)[1],descriptionOf=html=>html.match(/<meta name="description" content="([^"]*)"/)[1];
test('every document that must not be indexed says so in its header and in its text',async()=>{
  for(const [path,indexed] of [['/this-page-does-not-exist',false],['/search?q=usdt',false],['/blocks',true]]){
    const page=await document(path,()=>Response.json({}));
    const meta=page.html.match(/<meta name="robots" content="([^"]*)"/)[1];assert.equal(meta,page.headers.get('x-robots-tag'),path);assert.equal(/noindex/.test(meta),!indexed,path);
  }
});
test('a record whose name is already known has it in its title and description, in every language',async()=>{
  const token={address_hash:address,name:'Wrapped <Ether>',symbol:'WETH',decimals:'18',type:'ERC-20',total_supply:'1',holders_count:null};
  for(const lang of locales){
    const plain=await document(`/token/${address}?lang=${lang}`,fresh({...token,name:null,symbol:null})),named=await document(`/token/${address}?lang=${lang}`,fresh(token));
    assert(titleOf(named.html).startsWith('Wrapped &lt;Ether&gt; (WETH) · '),titleOf(named.html));
    assert(titleOf(named.html).endsWith(titleOf(plain.html)));assert.equal(descriptionOf(named.html),'Wrapped &lt;Ether&gt; (WETH) · '+descriptionOf(plain.html));
  }
  const nameless=await document('/address/'+address,fresh({hash:address,coin_balance:null,is_contract:false,_ink_source:'node'}));
  assert(!titleOf(nameless.html).includes(' · '+titleOf(nameless.html)));assert(!/undefined|null/.test(titleOf(nameless.html)));
});
test('a profile read from our node is an ordinary page',async()=>{
  const value={hash:address,coin_balance:null,is_contract:false,_ink_source:'node'};
  const page=await document('/address/'+address,()=>Response.json(value,{headers:{'x-ink-data-status':'fresh','x-ink-data-fetched-at':new Date().toISOString()}}));
  assert.equal(page.status,200);assert(page.html.includes('data-record-phase="ready"'));
});
test('the API server gives the title and description of the public site in all ten languages',()=>{
  const hash='0x'+'a'.repeat(64);
  for(const basePath of ['','/testnet'])for(const lang of locales)for(const path of ['/','/blocks','/deposits','/network','/tx/'+hash,'/address/'+address,'/apps/tydro','/batches/3']){
    const url=new URL(`http://local${path}?lang=${lang}`),html=String(renderPage(template,url,{origin:'https://inkexplorer.xyz',basePath}).body);
    const [title,description]=explorerPageMetadata(url,{basePath,locale:lang,translate:key=>message(lang,key),format:(key,values)=>formatMessage(lang,key,values)});
    const escaped=text=>text.replaceAll('&','&amp;').replaceAll("'",'&#39;').replaceAll('"','&quot;');
    assert(html.includes(`<title>${escaped(title)}</title>`),`${basePath}${path} ${lang}`);assert(html.includes(`content="${escaped(description)}"`),`${path} ${lang}`);
  }
});
