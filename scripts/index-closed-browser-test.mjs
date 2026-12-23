// The error block of a closed index, in its two forms. The API answers are simulated in the
// browser, so the test needs only a running preview: BASE_URL=http://127.0.0.1:4188.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {build} from 'vite';

const base=process.env.BASE_URL||'http://127.0.0.1:4188',out=process.env.INDEX_CLOSED_OUTPUT||'reports/index-closed';
await mkdir(out,{recursive:true});
const root=path.resolve(import.meta.dirname,'..');
// Three sections of one page, mounted out of order, as answers arrive.
const folder=await mkdtemp(path.resolve(out,'harness-')),entry=path.join(folder,'harness.tsx');
await writeFile(entry,`import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import ErrorState from ${JSON.stringify(root+'/src/ErrorState')};
import {message} from ${JSON.stringify(root+'/src/i18n')};
function Sections({t}){const [shown,setShown]=useState([false,true,true]);useEffect(()=>{window.show=setShown;},[]);
 return <div style={{display:'grid',gap:16}}>{shown.map((on,i)=>on&&<section key={i} data-section={i}><ErrorState t={t} error="indexUnavailable" onRetry={()=>{window.retried=i;}}/></section>)}<section data-section="asked"><ErrorState compact t={t} error={t('indexUnavailable')} onRetry={()=>{}}/></section></div>;}
const locale=document.documentElement.lang;
{const main=document.createElement('main');document.getElementById('root').replaceChildren(main);createRoot(main).render(<Sections t={key=>message(locale,key)}/>);}`);
const bundle=await build({root,configFile:false,logLevel:'error',define:{'process.env.NODE_ENV':'"production"'},build:{write:false,minify:false,lib:{entry,formats:['iife'],name:'harness'}}});
const harness=[bundle].flat()[0].output.find(file=>file.type==='chunk').code;

const browser=await chromium.launch({args:['--no-sandbox']}),failures=[];
const status=(state,reason=null)=>({index:{mode:'instance',state,reason,since:reason?'2026-12-22T10:05:00.000Z':null,credits:null},node:{online:true,synced:true,head:1}});
try{
 for(const [name,viewport] of [['desktop',{width:1366,height:900}],['phone',{width:390,height:844}]])for(const lang of ['en','fr','ar']){
  const context=await browser.newContext({viewport,isMobile:name==='phone',hasTouch:name==='phone'}),page=await context.newPage(),errors=[],id=`${name}-${lang}`;
  page.on('pageerror',error=>errors.push(error.message));
  let state='closed',reason='challenge',lists=0,statuses=0;
  await page.route('**/api/sources',route=>{statuses++;return route.fulfill({json:status(state,state==='closed'?reason:null)});});
  await page.route('**/api/explorer/optimism/batches',route=>{lists++;return state==='closed'?route.fulfill({status:503,json:{error:'indexUnavailable',reason}}):route.fulfill({json:{items:[],next_page_params:null}});});
  await page.route('**/api/explorer/optimism/batches/count',route=>state==='closed'?route.fulfill({status:503,json:{error:'indexUnavailable',reason}}):route.fulfill({json:7}));
  // Served from the page's own origin: its content policy stays in force.
  await page.route('**/index-closed-harness.js',route=>route.fulfill({contentType:'text/javascript',body:harness}));
  try{
   await page.clock.install();
   await page.goto(`${base}/batches?lang=${lang}`,{waitUntil:'domcontentloaded'});
   const block=page.locator('main .index-closed');await block.waitFor();
   assert.equal(await block.count(),1,'the count under the title does not repeat the alert');assert.equal(await block.getAttribute('role'),'status');
   assert.equal(await page.locator('main .table-toolbar').count(),0,'no toolbar over a list that cannot be shown');
   const text=await page.locator('body').innerText();assert(!/indexUnavailable|undefined|NaN/.test(text));
   await page.locator('.footer-sources').waitFor();
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scroll');
   assert.equal(await page.evaluate(()=>document.documentElement.dir),lang==='ar'?'rtl':'ltr');
   const button=await block.locator('button').boundingBox();assert(button.height>=(name==='phone'?44:36),`retry height ${button.height}`);
   await page.screenshot({path:`${out}/${id}-full.png`});
   // Ten minutes of closure: the list is not asked again, the small status a few times.
   const asked=lists;await page.clock.runFor(600000);assert.equal(lists,asked,'a closed index is not hammered');assert(statuses<=12,`${statuses} status requests`);
   // The reader's own retry always reaches the server.
   reason='credits';await block.locator('button').click();await page.waitForFunction(()=>/00:00/.test(document.querySelector('main .index-closed')?.innerText||''));assert(lists>asked);
   // The index opens: the page recovers by itself.
   state='open';for(let i=0;i<12&&await block.count();i++){await page.clock.runFor(60000);await new Promise(resolve=>setTimeout(resolve,60));}
   assert.equal(await block.count(),0,'the page recovers without the reader');

   // One explanation per page, wherever its sections stand and in whatever order they answer.
   state='closed';reason='challenge';await page.addScriptTag({url:'/index-closed-harness.js'});
   const forms=()=>page.evaluate(()=>[...document.querySelectorAll('[data-section]')].map(section=>section.dataset.section+(section.querySelector('.compact')?' line':' block')));
   await page.locator('[data-section="1"]').waitFor();assert.deepEqual(await forms(),['1 block','2 line','asked line']);
   assert.equal(await page.locator('[data-section] button').count(),1,'one button looks at the index for every section');assert.equal(await page.locator('[data-section="1"] button').count(),1);
   assert(!/indexUnavailable/.test(await page.locator('main').innerText()),'no message key on screen');
   await page.screenshot({path:`${out}/${id}-compact.png`});
   await page.evaluate(()=>window.show([true,true,true]));await page.locator('[data-section="0"]').waitFor();assert.deepEqual(await forms(),['0 block','1 line','2 line','asked line']);
   await page.evaluate(()=>window.show([false,false,true]));await page.locator('[data-section="0"]').waitFor({state:'detached'});assert.deepEqual(await forms(),['2 block','asked line']);
   await page.locator('[data-section="2"] button').click();assert.equal(await page.evaluate(()=>window.retried),2);
   await page.evaluate(()=>window.show([false,true,false]));await page.locator('[data-section="1"] small').waitFor();assert(/\d/.test(await page.locator('[data-section="1"] small').innerText()),'the time of the last look is told');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert.deepEqual(errors,[]);console.log('PASS',id);
  }catch(error){failures.push(id);console.log('FAIL',id,error.message);await page.screenshot({path:`${out}/${id}-failure.png`}).catch(()=>{});}
  await context.close();
 }
}finally{await browser.close();await rm(folder,{recursive:true,force:true});}
if(failures.length)process.exitCode=1;
