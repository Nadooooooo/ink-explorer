import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';
import { indexClosed } from './index-closed.mjs';

const base = process.env.BASE_URL || 'http://127.0.0.1:4188';
const output = process.env.SPACE_REVIEW_DIR || 'screenshots/space-review';
await mkdir(output, { recursive: true });
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const results = [];
const failures = [];
const homeBreakpoints = [760, 761, 1050, 1051, 1199, 1200];
// The list of an address's transactions is the index's. While it is closed, an address opens on
// what our node knows: its facts, then its latest token transfers. The list itself is then not tested.
const closed = await indexClosed(base);
try {
  for (const width of [320, 390, 768, 1920, 2560, ...homeBreakpoints]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: width < 500 ? 844 : 1080, isMobile: width < 500, hasTouch: width < 500 });
    for (const [name, route] of [['home', '/'], ['blocks', '/blocks'], ['analytics', '/analytics'], ['network', '/network'], ['search', '/search?q=WETH'], ['account', '/address/0x4c50254dafd191bba2a6e0517c1742caf1426df5'], ['contract', '/address/0x4200000000000000000000000000000000000006']]) {
      if (homeBreakpoints.includes(width) && name !== 'home') continue;
      await page.goto(base + route, { waitUntil: 'networkidle0', timeout: 30000 });
      await page.waitForFunction(() => !document.querySelector('main > .loading'));
      const metrics = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector)?.getBoundingClientRect().toJSON();
        const main = rect('main');
        const children = [...document.querySelector('main').children].map(el => el.getBoundingClientRect()).filter(r => r.height > 0);
        return {
          main, intro: rect('.home-intro'), search: [...document.querySelectorAll('header .global-search,header .mobile-search-trigger')].map(el=>el.getBoundingClientRect()).find(r=>r.width>0)?.toJSON(), counters: rect('.home-overview .metric-grid'), trend: rect('.signal-grid'), live: rect('.live-section'),
          addressActivity: rect('.address-activity'), firstTransaction: rect('.address-activity .tx-row'), nodeActivity: rect('.address-overview-activity .address-activity'),
          chartHeights: [...document.querySelectorAll('.interactive-chart')].map(el => el.getBoundingClientRect().height),
          gap: Math.max(0, ...children.slice(1).map((r, i) => r.top - children[i].bottom)),
          metricClipping: [...document.querySelectorAll('.home-overview .metric > strong')].filter(el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map(el => el.textContent),
          overflow: document.documentElement.scrollWidth - innerWidth,
          error: !!document.querySelector('main > .error-state'),
        };
      });
      const checks = {
        contentLoaded: !metrics.error,
        documentFits: metrics.overflow <= 1,
        wideCanvasUsed: width < 1920 || Math.abs(metrics.main.width-Math.min(1800,width-64))<=1,
        sectionSpacing: metrics.gap <= 56,
        chartsBounded: metrics.chartHeights.every(height => height <= 320),
        valuesReadable: metrics.metricClipping.length === 0,
      };
      if (name === 'home') {
        checks.searchReachable = width > 430 || metrics.search.bottom <= 620;
        checks.compactMobileCounters = width > 430 || metrics.counters.height <= 430;
        checks.desktopSummarySideBySide = width < 1200 || (Math.abs(metrics.counters.top - metrics.trend.top) <= 1 && Math.abs(metrics.counters.bottom - metrics.trend.bottom) <= 24);
        checks.liveContentReachable = width < 1200 || metrics.live.top <= 1000;
      }
      if ((name === 'account' || name === 'contract') && closed) checks.nodeActivityShown = !!metrics.nodeActivity;
      else if (name === 'account' || name === 'contract') {
        checks.activityVisibleByDefault = !!metrics.firstTransaction;
        checks.activityReachable = !!metrics.addressActivity && metrics.addressActivity.top <= (width <= 760 ? 700 : 550);
      }
      for (const [check, passed] of Object.entries(checks)) if (!passed) failures.push(`${name} ${width}px: ${check}`);
      const proof = `after-${name}-${width}.png`;
      await page.screenshot({ path: `${output}/${proof}`, fullPage: true });
      results.push({ name, route, width, metrics, checks, proof, result: Object.values(checks).every(Boolean) ? 'passed' : 'failed' });
    }
    await page.close();
  }
} finally {
  await browser.close();
  await writeFile(`${output}/results.json`, JSON.stringify({ recordedAt: new Date().toISOString(), results, failures }, null, 2));
}
assert.deepEqual(failures, [], failures.join('\n'));
console.log(`Space usage test passed (${results.length} route/viewport cases, measured density and full-page visual proofs${closed ? '; index closed: the transaction list of an address is not tested' : ''}).`);
