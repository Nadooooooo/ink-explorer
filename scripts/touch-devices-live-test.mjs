// Touch devices on real data: phones and tablets in the three engines open the pages people use most
// (home, statistics, lists, records) and use them with their fingers.
//
//   BASE_URL=http://127.0.0.1:4188 node scripts/touch-devices-live-test.mjs
//   TOUCH_DEVICES=iphone,pixel   only some devices
//   TOUCH_OUTPUT=reports/touch-devices   screenshots and summary.json
//
// For every page: it loads without a script error, a failed section or a horizontal scroll bar, and
// its controls are large enough to tap (WCAG 2.5.8: 24 × 24 CSS px). For every chart: a vertical
// swipe still scrolls the page (touch-action), a tap shows one value inside the screen, and on
// Chromium a horizontal finger drag moves along the series. On phones the menu opens and its links
// work, and the search box takes a hash.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,firefox,webkit,devices} from 'playwright-core';
import {indexClosed} from './index-closed.mjs';

const base=process.env.BASE_URL||'http://127.0.0.1:4188';
const output=process.env.TOUCH_OUTPUT||'reports/touch-devices';
const deadline=Number(process.env.TOUCH_LOAD_MS||30000);
const profiles={
  pixel:{engine:'chromium',options:devices['Pixel 7'],phone:true},
  iphone:{engine:'webkit',options:devices['iPhone 15'],phone:true},
  'iphone-se':{engine:'webkit',options:devices['iPhone SE (3rd gen)'],phone:true},
  // Firefox has no mobile mode in Playwright: a phone-sized touch screen is the closest.
  'firefox-phone':{engine:'firefox',options:{viewport:{width:412,height:915},hasTouch:true,deviceScaleFactor:2.6},phone:true},
  ipad:{engine:'webkit',options:devices['iPad Pro 11 landscape'],phone:false},
  'galaxy-tab':{engine:'chromium',options:devices['Galaxy Tab S4'],phone:false},
};
const chosen=(process.env.TOUCH_DEVICES||Object.keys(profiles).join(',')).split(',');

// One current transaction, read from the tested site, so record pages are always real.
const sample=await fetch(`${base}/api/explorer/transactions`).then(response=>response.json());
const transaction=sample.items?.find(item=>typeof item?.hash==='string')?.hash;
assert.ok(transaction,'The tested site must list a current transaction');
const pages=[
  ['home','/'],['stats','/stats'],['analytics','/analytics'],['gas','/gas-tracker'],['usage','/usage'],
  ['blocks','/blocks'],['transactions','/txs'],['transaction',`/tx/${transaction}`],
  ['address','/address/0x4200000000000000000000000000000000000006'],['tokens','/tokens'],['pools','/pools'],['apps','/apps'],
  ['sepolia-home','/testnet'],['sepolia-stats','/testnet/stats'],
];

const launchers={chromium,firefox,webkit};
const launchOptions=engine=>engine==='chromium'?{executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']}:{};
const results=[];

/** Waits until what is on screen has stopped reading for half a second. Cards further down load
 *  when they are scrolled to, so they are not waited for here. */
async function settled(page) {
  const end=Date.now()+deadline;
  let quietSince=0;
  while(Date.now()<end) {
    const busy=await page.evaluate(()=>[...document.querySelectorAll('.pending-value,[aria-busy="true"],.skeleton:not([hidden])')]
      .filter(element=>{const box=element.getBoundingClientRect();return box.height>0&&box.bottom>0&&box.top<innerHeight;}).length).catch(()=>1);
    if(busy===0){quietSince||=Date.now();if(Date.now()-quietSince>=500)return true;}
    else quietSince=0;
    await page.waitForTimeout(250);
  }
  return false;
}

/** Controls a finger has to hit, smaller than 24 × 24 CSS px (inline text links are exempt). */
const smallTargets=page=>page.evaluate(()=>[...document.querySelectorAll('button,select,input:not([type=hidden]),summary,[role=tab],[role=button]')]
  .filter(element=>{
    const box=element.getBoundingClientRect(),style=getComputedStyle(element);
    if(!box.width||!box.height||style.visibility==='hidden'||element.closest('[hidden],[inert]'))return false;
    return box.width<24||box.height<24;
  })
  .map(element=>`${element.tagName.toLowerCase()}${element.className&&typeof element.className==='string'?'.'+element.className.trim().split(/\s+/).join('.'):''} ${Math.round(element.getBoundingClientRect().width)}×${Math.round(element.getBoundingClientRect().height)} "${(element.getAttribute('aria-label')||element.textContent||'').trim().slice(0,30)}"`));

/** Chromium only: a real finger drag, through the DevTools protocol. */
async function drag(page,from,to,y) {
  const session=await page.context().newCDPSession(page);
  const point=x=>[{x,y,radiusX:4,radiusY:4,force:1,id:1}];
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:point(from)});
  for(let step=1;step<=8;step++)await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:point(from+(to-from)*step/8)});
  await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await session.detach();
}

/** Scrolls down a screen at a time, as a reader would, so cards that load on approach are read. */
async function readWholePage(page) {
  for(let step=0;step<40;step++) {
    const more=await page.evaluate(()=>{const before=scrollY;scrollBy({top:innerHeight*.9,behavior:'instant'});return scrollY>before;});
    await page.waitForTimeout(350);
    if(!more)break;
  }
  await settled(page);
  await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
}

/** Where a chart sits once it has stopped moving (two equal readings 200 ms apart), within 4 s. */
async function steadyBox(page,locator) {
  let last=await locator.boundingBox();
  for(const deadline=Date.now()+4000;Date.now()<deadline;) {
    await page.waitForTimeout(200);
    const next=await locator.boundingBox();
    if(last&&next&&Math.abs(next.x-last.x)<1&&Math.abs(next.y-last.y)<1&&Math.abs(next.width-last.width)<1)return next;
    last=next;
  }
  return last;
}

/** Up to three charts: vertical scrolling stays free, a tap shows one value inside the screen, a finger drag moves along the series. */
async function checkCharts(page,profile,issues) {
  const charts=page.locator('.interactive-chart');
  const count=Math.min(3,await charts.count());
  let checked=0;
  for(let index=0;index<count;index++) {
    const chart=charts.nth(index);
    if(!await chart.isVisible())continue;
    await chart.evaluate(element=>element.scrollIntoView({block:'center',behavior:'instant'}));
    const touchAction=await chart.evaluate(element=>getComputedStyle(element).touchAction);
    if(!/pan-y|auto|manipulation/.test(touchAction))issues.push(`chart ${index}: touch-action ${touchAction} blocks vertical scrolling`);
    let box=await steadyBox(page,chart);
    if(!box||box.width<100){issues.push(`chart ${index}: too small to use (${box?.width}px)`);continue;}
    const tooltip=page.locator('.chart-tooltip');
    // The site hides a tooltip on any scroll, on purpose. While a card above is still
    // loading, the browser's scroll anchoring scrolls the page and hides the value just
    // shown, so the tap waits for the chart to stop moving and is retried as a person would.
    let shown=false;
    for(let attempt=0;attempt<3&&!shown;attempt++) {
      if(attempt)box=await steadyBox(page,chart)??box;
      await page.touchscreen.tap(box.x+box.width*.5,box.y+box.height*.55);
      shown=await tooltip.first().waitFor({timeout:3000}).then(()=>true,()=>false);
    }
    const y=box.y+box.height*.55;
    if(!shown){issues.push(`chart ${index}: a tap shows no value`);continue;}
    if(await tooltip.count()!==1)issues.push(`chart ${index}: ${await tooltip.count()} tooltips at once`);
    const tip=await tooltip.first().boundingBox(),width=page.viewportSize().width;
    if(tip&&(tip.x<-1||tip.x+tip.width>width+1))issues.push(`chart ${index}: tooltip leaves the screen (${Math.round(tip.x)}…${Math.round(tip.x+tip.width)} of ${width})`);
    const first=await tooltip.first().innerText();
    if(!first.trim())issues.push(`chart ${index}: empty tooltip`);
    if(profile.engine==='chromium') {
      await drag(page,box.x+box.width*.15,box.x+box.width*.85,y);
      const after=await tooltip.first().innerText().catch(()=>'');
      if(!after||after===first)issues.push(`chart ${index}: a horizontal finger drag does not move along the series`);
    }
    await page.keyboard.press('Escape').catch(()=>{});
    checked++;
  }
  return checked;
}

/** The /usage bars: a tap on a bar shows its totals, inside the screen. */
async function checkUsageBars(page,issues) {
  const plot=page.locator('.usage-plot');
  if(!await plot.count())return 0;
  const bars=plot.locator('.usage-bars > span:has(.usage-bar)');
  const count=await bars.count();
  if(!count){issues.push('usage: no bar to tap');return 0;}
  const bar=bars.nth(Math.floor(count/2));
  await bar.evaluate(element=>element.scrollIntoView({block:'center',behavior:'instant'}));
  const box=await bar.boundingBox();
  await page.touchscreen.tap(box.x+box.width/2,box.y+box.height-4);
  const tooltip=page.locator('.usage-tooltip');
  if(!await tooltip.waitFor({timeout:3000}).then(()=>true,()=>false)){issues.push('usage: a tap on a bar shows nothing');return 0;}
  const tip=await tooltip.boundingBox(),width=page.viewportSize().width;
  if(tip&&(tip.x<-1||tip.x+tip.width>width+1))issues.push(`usage: tooltip leaves the screen (${Math.round(tip.x)}…${Math.round(tip.x+tip.width)} of ${width})`);
  return 1;
}

async function checkMenu(page,issues) {
  const trigger=page.locator('.drawer-trigger');
  if(!await trigger.isVisible()){issues.push('menu: no menu button on a phone');return;}
  await trigger.tap();
  const drawer=page.locator('#mobile-navigation');
  if(!await drawer.waitFor({state:'visible',timeout:3000}).then(()=>true,()=>false)){issues.push('menu: a tap does not open it');return;}
  // Links are grouped: "Blockchain" opens the group that holds Blocks.
  await drawer.getByRole('button',{name:'Blockchain'}).tap().catch(()=>{});
  const link=drawer.locator('a[href$="/blocks"]').first();
  if(!await link.waitFor({state:'visible',timeout:3000}).then(()=>true,()=>false)){issues.push('menu: no link to blocks');return;}
  await link.tap();
  await page.waitForURL(/\/blocks(?:[?#]|$)/,{timeout:10000}).catch(()=>issues.push('menu: the blocks link does not navigate'));
  if(await drawer.isVisible().catch(()=>false))issues.push('menu: still open after navigation');
}

async function checkSearch(page,issues) {
  const box=page.locator('form[role="search"] input:visible, .global-search input:visible').first();
  if(!await box.count()){issues.push('search: no visible search box');return;}
  await box.tap();
  await box.fill(transaction);
  await box.press('Enter');
  await page.waitForURL(url=>url.pathname.toLowerCase().includes(`/tx/${transaction.toLowerCase()}`),{timeout:15000}).catch(()=>issues.push('search: a transaction hash does not open the transaction'));
}

await mkdir(output,{recursive:true});
// Mainnet's index may refuse programs: its sections say so, and the browser logs each 503.
const closed=await indexClosed(base);
for(const name of chosen) {
  const profile=profiles[name];
  assert.ok(profile,`Unknown device ${name}`);
  const browser=await launchers[profile.engine].launch(launchOptions(profile.engine));
  try {
    const {defaultBrowserType,...options}=profile.options;
    if(profile.engine==='firefox')delete options.isMobile;
    const context=await browser.newContext({...options,locale:'en-US'});
    for(const [label,path] of pages) {
      const page=await context.newPage(),issues=[],errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.on('console',message=>{if(message.type()==='error'&&!(closed&&/status of 503/.test(message.text())))errors.push(`console: ${message.text().slice(0,160)}`);});
      const started=Date.now();
      try {
        await page.goto(base+path,{waitUntil:'domcontentloaded',timeout:60000});
        if(!await settled(page))issues.push(`still loading after ${deadline/1000} s`);
        const loadMs=Date.now()-started;
        const layout=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth-innerWidth,viewport:document.querySelector('meta[name=viewport]')?.content||'',
          failed:[...document.querySelectorAll('.error-state,.chart-error')].filter(element=>element.getBoundingClientRect().height>0).map(element=>element.textContent.trim().slice(0,80)),
          text:document.querySelector('main')?.innerText.length||0}));
        if(layout.overflow>1)issues.push(`horizontal scroll: ${layout.overflow}px wider than the screen`);
        if(/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/.test(layout.viewport))issues.push('pinch zoom is blocked');
        for(const text of layout.failed)issues.push(`failed section: ${text}`);
        if(layout.text<80)issues.push('almost no content');
        await readWholePage(page);
        const lower=await page.evaluate(()=>[...document.querySelectorAll('.error-state,.chart-error')].filter(element=>element.getBoundingClientRect().height>0).map(element=>element.textContent.trim().slice(0,80)));
        for(const text of lower)if(!layout.failed.includes(text))issues.push(`failed section further down: ${text}`);
        const small=await smallTargets(page);
        for(const target of small.slice(0,6))issues.push(`small tap target: ${target}`);
        const charts=await checkCharts(page,profile,issues)+await checkUsageBars(page,issues);
        await page.screenshot({path:`${output}/${name}-${label}.png`,fullPage:false});
        if(profile.phone&&label==='blocks')await checkMenu(page,issues);
        if(label==='home')await checkSearch(page,issues);
        for(const error of errors)issues.push(error);
        results.push({device:name,engine:profile.engine,page:label,loadMs,charts,issues});
        console.log(`${issues.length?'FAIL':'PASS'} ${name} ${label} ${loadMs} ms${charts?`, ${charts} chart(s)`:''}${issues.length?'\n   - '+issues.join('\n   - '):''}`);
      } catch(error) {
        results.push({device:name,engine:profile.engine,page:label,issues:[String(error.message||error).split('\n')[0]]});
        console.log(`FAIL ${name} ${label}: ${String(error.message||error).split('\n')[0]}`);
      } finally {
        await page.close();
      }
    }
    await context.close();
  } finally {
    await browser.close();
  }
}
await writeFile(`${output}/summary.json`,JSON.stringify(results,null,1));
const failed=results.filter(result=>result.issues.length);
console.log(`${results.length-failed.length}/${results.length} device × page checks without an issue`);
process.exitCode=failed.length?1:0;
