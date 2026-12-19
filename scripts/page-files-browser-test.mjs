// Pages whose code is a separate file: no spinner between the placeholder and the page,
// the current page stays readable while a link is followed, and a failed file can be retried.
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright-core';
const base=process.env.BASE_URL||'http://127.0.0.1:4310';
const pages=['/internal-txs','/accounts','/deposits','/token-transfers','/txs','/approvals','/developers','/usage','/contracts','/gas-tracker'];
const watch=()=>{
  // Every distinct state of the page body, seen at each frame.
  window.__states=[];let last='';
  const look=()=>{const main=document.querySelector('main');if(main){const spinner=[...main.querySelectorAll('.loading')].some(node=>node.checkVisibility?.()&&node.parentElement.matches('main,.explorer-route-loading'));const state=spinner?'spinner':'page';if(state!==last){window.__states.push(state);last=state;}}requestAnimationFrame(look);};
  requestAnimationFrame(look);
};
for(const [engine,launcher] of Object.entries({chromium,firefox,webkit})){
  const browser=await launcher.launch(engine==='chromium'?{args:['--no-sandbox']}:{});
  try{
    for(const path of pages){
      const context=await browser.newContext({viewport:{width:390,height:900}}),page=await context.newPage();
      await page.addInitScript(watch);
      await page.goto(base+path,{waitUntil:'domcontentloaded'});
      await page.locator('main h1').first().waitFor();await page.waitForTimeout(900);
      const states=await page.evaluate(()=>window.__states);
      assert(!states.includes('spinner'),`${engine} ${path}: ${states.join(' → ')}`);
      await context.close();
    }
    console.log(JSON.stringify({engine,check:'first paint without a spinner',pages:pages.length,passed:true}));

    {// Following a link: the old page stays until the new one is ready.
      const context=await browser.newContext({viewport:{width:1440,height:900}}),page=await context.newPage();
      await context.route(/\/assets\/module-LedgerPages-[^/]+\.js$/,async route=>{await new Promise(done=>setTimeout(done,250));await route.continue();});
      await page.addInitScript(watch);
      await page.goto(base+'/blocks',{waitUntil:'domcontentloaded'});await page.locator('main h1').first().waitFor();await page.waitForTimeout(500);
      // The menu holds the link; a direct activation skips the pointer, which would already load the file.
      await page.getByRole('button',{name:'Blockchain',exact:true}).click();
      const link=page.locator('a[href^="/accounts"]').first();await link.waitFor({state:'attached'});
      await link.evaluate(node=>node.click());
      assert.equal(new URL(page.url()).pathname,'/blocks','The address changes together with the page');
      await page.waitForURL(url=>url.pathname==='/accounts');await page.waitForTimeout(700);
      assert(!(await page.evaluate(()=>window.__states)).includes('spinner'),'No spinner while a link is followed');
      await context.close();
      console.log(JSON.stringify({engine,check:'followed link',passed:true}));
    }
    {// A file that never arrives must not keep the page on its placeholder.
      const context=await browser.newContext({viewport:{width:390,height:900}}),page=await context.newPage();
      let blocked=0;await context.route(/\/assets\/module-LedgerPages-[^/]+\.js$/,route=>{blocked++;return route.fulfill({status:404,headers:{'cache-control':'no-store','content-type':'text/plain'},body:'missing'});});
      await page.goto(base+'/accounts',{waitUntil:'domcontentloaded'});
      await page.getByRole('button',{name:/retry|reload|try again/i}).or(page.locator('main [role="alert"]')).first().waitFor({timeout:8000});
      assert(blocked>0);await page.locator('header nav,header button').first().waitFor();
      await context.close();
      console.log(JSON.stringify({engine,check:'missing file is reported',passed:true}));
    }
  }finally{await browser.close();}
}
