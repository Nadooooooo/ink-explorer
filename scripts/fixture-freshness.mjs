// Import this first in a browser test that simulates API answers: each simulated
// JSON success then states when it was read, as the real server always does. The
// explorer treats an answer without that statement as not yet current and keeps
// asking. A fixture that sets these headers itself is left as written.
import {chromium} from 'playwright-core';

const browser=await chromium.launch({args:['--no-sandbox']});
const page=await browser.newPage(),sample=Promise.withResolvers();
await page.route('**/*',route=>{sample.resolve(Object.getPrototypeOf(route));return route.fulfill({body:''});});
await page.goto('http://fixture.invalid/');
const prototype=await sample.promise,fulfill=prototype.fulfill;
await browser.close();
prototype.fulfill=function(options={}) {
  const type=String(options.contentType||options.headers?.['content-type']||'');
  const status=options.status??200;
  if(status<200||status>299||options.json===undefined&&!type.includes('json'))return fulfill.call(this,options);
  const now=new Date();
  return fulfill.call(this,{...options,headers:{date:now.toUTCString(),'x-ink-data-status':'fresh','x-ink-data-fetched-at':now.toISOString(),...options.headers,...type?{'content-type':type}:{}}});
};
