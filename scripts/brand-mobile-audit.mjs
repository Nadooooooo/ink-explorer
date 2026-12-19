// Matrix audit of every public route: layout, touch ergonomics, readability,
// contrast, Ink palette compliance, fonts and charts, in light and dark themes.
// Usage: BASE_URL=http://127.0.0.1:4297 AUDIT_OUTPUT=reports/audit node scripts/brand-mobile-audit.mjs
// AUDIT_PLAN=quick limits the matrix to one engine, two widths and both themes.
import { chromium, firefox, webkit } from 'playwright-core';
import { mkdir, readFile, appendFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const base = process.env.BASE_URL || 'http://127.0.0.1:4297';
const output = resolve(process.env.AUDIT_OUTPUT || 'reports/brand-mobile-audit');
const concurrency = Number(process.env.AUDIT_CONCURRENCY || 5);
const only = (process.env.AUDIT_ROUTES || '').split(',').filter(Boolean);
const axeSource = await readFile(resolve('node_modules/axe-core/axe.min.js'), 'utf8');
await mkdir(`${output}/shots`, { recursive: true });
const log = `${output}/results.jsonl`;
await writeFile(log, '');

const api = async path => { const r = await fetch(`${base}/api/${path}`); if (!r.ok) throw Error(`${path} ${r.status}`); return r.json(); };
const [overview, tokens, pools] = await Promise.all([api('overview'), api('explorer/tokens'), api('contract-info/pools')]);
const tx = overview.transactions[0];
const eoa = tx.from.hash;
const nftContract = '0x1b35d13a2E2528f192637F14B05f0Dc0e7dEB566';

// Ids that only exist after a catalogue answers are discovered once, through the UI itself.
async function discover(browser) {
  const page = await browser.newPage();
  const found = {};
  for (const [key, route, pattern] of [['chart', '/analytics', /^\/stats\/[\w-]+$/], ['batch', '/batches', /^\/batches\/\d+$/], ['app', '/apps', /^\/apps\/[\w-]+$/]]) {
    try {
      await page.goto(base + route, { waitUntil: 'load', timeout: 45000 });
      await page.waitForFunction(re => [...document.querySelectorAll('main a[href]')].some(a => new RegExp(re).test(new URL(a.href).pathname)), pattern.source, { timeout: 30000 });
      found[key] = await page.evaluate(re => [...document.querySelectorAll('main a[href]')].map(a => new URL(a.href).pathname).find(p => new RegExp(re).test(p)), pattern.source);
    } catch { /* The route is simply skipped. */ }
  }
  await page.close();
  return found;
}

function mainnetRoutes(found) {
  return [
    ['home', '/'], ['search', '/search?q=WETH'], ['blocks', '/blocks'], ['transactions', '/txs'],
    ['filtered-activity', '/txs?activity=filtered'], ['internal-txs', '/internal-txs'], ['deposits', '/deposits'],
    ['withdrawals', '/withdrawals'], ['batches', '/batches'], ...(found.batch ? [['batch', found.batch]] : []),
    ['dispute-games', '/dispute-games'], ['ops', '/ops'], ['accounts', '/accounts'], ['contracts', '/contracts'],
    ['name-services', '/name-services'], ['tokens', '/tokens'], ['token-transfers', '/token-transfers'],
    ['pools', '/pools'], ['analytics', '/analytics'], ...(found.chart ? [['chart', found.chart]] : []),
    ['gas-tracker', '/gas-tracker'], ['network', '/network'], ['usage', '/usage'], ['apps', '/apps'],
    ...(found.app ? [['app', found.app]] : []), ['app-legacy', '/apps/across-protocol'], ['developers', '/developers'], ['advanced', '/advanced'],
    ['contract-verification', '/contract-verification'], ['public-tags', '/public-tags/submit'],
    ['approvals', '/approvals'], ['approvals-address', `/approvals/${eoa}`],
    ['block', `/block/${overview.blocks[0].height}`], ['transaction', `/tx/${tx.hash}`],
    ['address', `/address/${eoa}`], ['contract', '/address/0x4200000000000000000000000000000000000006'],
    ['token', `/token/${tokens.items[0].address_hash}`], ['nft-collection', `/token/${nftContract}`],
    ['nft', `/token/${nftContract}/instance/545`], ['pool', `/pools/${pools.items[0].pool_id}`],
    ['not-found', '/missing-page'],
  ];
}
const testnetRoutes = [
  ['t-home', '/testnet/'], ['t-blocks', '/testnet/blocks'], ['t-transactions', '/testnet/txs'], ['t-tokens', '/testnet/tokens'],
  ['t-analytics', '/testnet/analytics'], ['t-gas-tracker', '/testnet/gas-tracker'], ['t-network', '/testnet/network'],
  ['t-contracts', '/testnet/contracts'], ['t-apps', '/testnet/apps'], ['t-usage', '/testnet/usage'],
];

// Each run: engine, viewport, theme, language, which routes, and what to collect.
function plan(routes) {
  const phones = [[320, 640], [360, 780], [375, 812], [390, 844], [414, 896], [430, 932]];
  const runs = [];
  const add = (engine, [width, height], theme, lang, set, extra = {}) => runs.push({ engine, width, height, theme, lang, routes: set, ...extra });
  if (process.env.AUDIT_PLAN === 'quick') {
    for (const theme of ['light', 'dark']) for (const size of [[390, 844], [1440, 900]]) add('chromium', size, theme, 'en', routes, { shots: true, axe: true, colours: true });
    return runs;
  }
  for (const theme of ['light', 'dark']) {
    for (const size of [...phones, [844, 390], [768, 1024], [1024, 768], [1440, 900]]) {
      const key = size[0] === 390 || size[0] === 1440;
      add('chromium', size, theme, 'en', routes, { shots: key || size[0] === 320 || size[0] === 844, axe: key, colours: key });
    }
    for (const size of [[320, 640], [390, 844], [844, 390], [1024, 768]]) add('webkit', size, theme, 'en', routes, { shots: size[0] === 390, colours: size[0] === 390 });
    add('chromium', [390, 844], theme, 'ar', routes, { shots: true, axe: theme === 'light' });
    add('chromium', [390, 844], theme, 'fr', routes, { shots: theme === 'dark' });
    add('chromium', [390, 844], theme, 'ja', routes, { shots: theme === 'light' });
    add('chromium', [390, 844], theme, 'en', testnetRoutes, { shots: true, axe: true, colours: true });
    add('chromium', [1440, 900], theme, 'en', testnetRoutes, { colours: true });
  }
  add('chromium', [320, 640], 'light', 'ar', routes, {});
  for (const size of [[360, 780], [390, 844], [1440, 900]]) add('firefox', size, 'light', 'en', routes, { shots: size[0] === 390 });
  add('firefox', [390, 844], 'dark', 'en', routes, {});
  return runs;
}

// Runs inside the page. Everything returned is plain JSON.
function inspect({ touch, collectColours }) {
  const vw = innerWidth;
  // Painted on screen (decorative charts included) versus exposed as readable content.
  const rendered = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity) > 0.05 && !e.closest('.liquid-atmosphere,.sr-only,[hidden]'); };
  const visible = e => rendered(e) && !e.closest('[aria-hidden="true"]');
  const describe = e => { const cls = typeof e.className === 'string' ? e.className : e.className?.baseVal || ''; const label = (e.getAttribute('aria-label') || e.textContent || e.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 50); return `${e.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/).slice(0, 3).join('.') : ''}${label ? ` "${label}"` : ''}`; };
  const all = [...document.querySelectorAll('body *')].filter(e => !['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK'].includes(e.tagName));
  const shown = all.filter(visible), painted = all.filter(rendered);
  const clipsX = e => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (['auto', 'scroll', 'hidden', 'clip'].includes(s.overflowX)) return true; if (s.position === 'fixed') return false; } return false; };
  const overflow = document.documentElement.scrollWidth - vw;
  const outside = shown.filter(e => { const r = e.getBoundingClientRect(); return r.width > 2 && (r.right > vw + 1 || r.left < -1) && !clipsX(e) && getComputedStyle(e).position !== 'fixed'; }).map(describe);
  const ownText = e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  const cutControls = [...document.querySelectorAll('button,a[href],input,select,summary')].filter(e => shown.includes(e)).flatMap(e=>{const r=e.getBoundingClientRect();for(let a=e.parentElement;a&&a!==document.body;a=a.parentElement){const s=getComputedStyle(a);if(/auto|scroll/.test(s.overflowX)||s.textOverflow==='ellipsis'||a.matches('.sr-only'))return [];if(/hidden|clip/.test(s.overflowX)){const q=a.getBoundingClientRect();if(r.right>q.right+1||r.left<q.left-1)return [describe(e)];}}return [];});
  const clipped = shown.filter(e => { const s = getComputedStyle(e); return ['hidden', 'clip'].includes(s.overflowX) && s.textOverflow !== 'ellipsis' && e.scrollWidth > e.clientWidth + 2 && ownText(e) && !e.matches('svg *'); }).map(describe);
  const interactive = shown.filter(e => e.matches('a[href],button,select,input:not([type=hidden]),textarea,summary,[role=button],[role=tab],[role=link]') && !e.closest('.skip-link'));
  const inlineLink = e => e.tagName === 'A' && getComputedStyle(e).display === 'inline' && [...(e.parentElement?.childNodes || [])].some(n => n !== e && n.nodeType === 3 && n.textContent.trim());
  const tooSmall = [], belowComfort = [];
  if (touch) for (const e of interactive) {
    const r = e.getBoundingClientRect();
    if (inlineLink(e)) continue;
    if (r.width < 24 || r.height < 24) tooSmall.push(`${describe(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    else if (vw <= 760) {
      const min = e.matches('[type=checkbox],[type=radio]') ? 24 : e.matches('select,input,textarea') ? 44 : e.matches('a') ? 32 : 36;
      if (r.height < min - .5) belowComfort.push(`${describe(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }
  const smallText = [...new Set(shown.filter(e => ownText(e) && parseFloat(getComputedStyle(e).fontSize) < 11.95 && !e.closest('svg')).map(e => `${describe(e)} ${getComputedStyle(e).fontSize}`))];
  const svgText = [...new Set([...document.querySelectorAll('svg text')].filter(visible).filter(e => parseFloat(getComputedStyle(e).fontSize) < 11.95).map(e => `${describe(e)} ${getComputedStyle(e).fontSize}`))];
  const tinyFields = touch ? interactive.filter(e => e.matches('input:not([type=checkbox],[type=radio],[type=file]),select,textarea') && parseFloat(getComputedStyle(e).fontSize) < 16).map(describe) : [];
  const header = [...document.querySelectorAll('header > *')].filter(visible).filter(e => e.tagName !== 'NAV');
  const headerCollisions = header.flatMap((a, i) => header.slice(i + 1).filter(b => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1; }).map(b => `${describe(a)} × ${describe(b)}`));
  const brokenImages = [...document.querySelectorAll('img')].filter(visible).filter(e => e.complete && e.naturalWidth === 0).map(e => e.currentSrc || e.src).slice(0, 8);
  const brand = document.querySelector('header .brand');
  const logo = brand ? brand.getBoundingClientRect() : null;
  // Colours: parsed computed values, the nearest painted backdrop and the role of each paint.
  const parse = value => { const m = value?.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
  // Gradient stops are paint too: computed background images list them as rgb().
  const stops = e => { const image = getComputedStyle(e).backgroundImage; return image.includes('gradient(') ? [...image.matchAll(/rgba?\([^)]+\)/g)].map(m => parse(m[0])) : []; };
  const hex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const lum = c => { const f = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(c.r) + .7152 * f(c.g) + .0722 * f(c.b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const backdrop = e => { for (let p = e; p; p = p.parentElement) { const c = parse(getComputedStyle(p).backgroundColor); if (c && c.a > .9) return c; } return parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 }; };
  const colours = {};
  const note = (c, role, e) => { if (!c || c.a < .05) return; const key = `${hex(c)}|${role}`; colours[key] = colours[key] || { hex: hex(c), role, count: 0, sample: describe(e) }; colours[key].count++; };
  if (collectColours) for (const e of painted) {
    const s = getComputedStyle(e);
    if (e instanceof SVGElement) {
      if (e.matches('path,line,polyline,rect,circle,polygon')) { if (s.stroke !== 'none') note(parse(s.stroke), 'svg-stroke', e); if (s.fill !== 'none') note(parse(s.fill), 'svg-fill', e); }
      continue;
    }
    if (ownText(e)) note(parse(s.color), 'text', e);
    note(parse(s.backgroundColor), 'background', e);
    for (const stop of stops(e)) note(stop, 'gradient', e);
    if (parseFloat(s.borderTopWidth) > 0) note(parse(s.borderTopColor), 'border', e);
  }
  // Text-coloured rules read as heavy black (or white) lines: separators use --line.
  const inkProbe = document.createElement('i'); inkProbe.style.color = 'var(--ink)'; document.body.append(inkProbe);
  const ink = getComputedStyle(inkProbe).color; inkProbe.remove();
  const inkBorders = [...new Set(shown.filter(e => { const s = getComputedStyle(e); return ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== 'none' && s[`border${side}Color`] === ink); }).map(describe))].slice(0, 10);
  const charts = [...document.querySelectorAll('svg.sparkline,svg.utilization-gauge,.usage-bars,.gas-block-bars')].filter(rendered).map(svg => {
    const bg = backdrop(svg.parentElement || svg);
    const lines = svg instanceof SVGElement
      ? [...svg.querySelectorAll('path:not(.gridline),polyline,line:not(.chart-crosshair),circle')].flatMap(p => [parse(getComputedStyle(p).stroke), parse(getComputedStyle(p).fill)]).filter(c => c && c.a > .5)
      : [...svg.querySelectorAll('span,i')].filter(rendered).flatMap(p => [parse(getComputedStyle(p).backgroundColor), ...stops(p)]).filter(c => c && c.a > .5);
    const grid = svg.querySelector?.('.gridline'), axis = svg.closest('section,article,.stat-chart,.signal-main')?.querySelector('.chart-axis,.chart-y-axis,.gas-chart-scale,.usage-axis');
    const best = lines.reduce((m, c) => Math.max(m, ratio(c, bg)), 0);
    const r = svg.getBoundingClientRect();
    const axisColour = axis ? parse(getComputedStyle(axis).color) : null;
    return { chart: describe(svg.closest('section,article,.stat-chart') || svg).slice(0, 90), kind: svg.getAttribute('class'), size: `${Math.round(r.width)}x${Math.round(r.height)}`, strokes: [...new Set(lines.map(hex))], grid: grid ? getComputedStyle(grid).stroke : null, axis: axisColour ? hex(axisColour) : null, axisContrast: axisColour ? Math.round(ratio(axisColour, bg) * 100) / 100 : null, backdrop: hex(bg), contrast: Math.round(best * 100) / 100 };
  });
  const fonts = { body: getComputedStyle(document.body).fontFamily, heading: getComputedStyle(document.querySelector('h1') || document.body).fontFamily, mono: (() => { const m = document.querySelector('.mono,code,.hash,[class*="mono"]'); return m ? getComputedStyle(m).fontFamily : null; })(), loaded: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/"/g, '')).filter((v, i, a) => a.indexOf(v) === i) };
  return { overflow, outside: [...new Set(outside)].slice(0, 12), clipped: [...new Set([...clipped, ...cutControls.map(x => `cut ${x}`)])].slice(0, 12), tooSmall: [...new Set(tooSmall)].slice(0, 15), belowComfort: [...new Set(belowComfort)].slice(0, 15), smallText: smallText.slice(0, 12), svgText: svgText.slice(0, 8), tinyFields: [...new Set(tinyFields)], headerCollisions, brokenImages, inkBorders, logo: logo ? `${Math.round(logo.width)}x${Math.round(logo.height)}` : null, colours: Object.values(colours), charts, fonts, theme: document.documentElement.dataset.theme, dir: document.documentElement.dir, lang: document.documentElement.lang, title: document.title, h1: document.querySelector('h1')?.textContent?.trim().slice(0, 80) || null, errorState: !!document.querySelector('main .error-state'), pageHeight: document.documentElement.scrollHeight };
}

async function visit(page, route) {
  const response = await page.goto(base + route, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('main > .loading, .explorer-route-loading'), null, { timeout: 30000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
  // Charts below the fold mount on approach: walk the page once, then return to the top.
  await page.evaluate(async () => {
    for (let y = 0, step = Math.max(300, innerHeight * .8); y < Math.min(document.documentElement.scrollHeight, 15000); y += step) { scrollTo(0, y); await new Promise(done => setTimeout(done, 60)); }
    scrollTo(0, 0);
  });
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(700);
  return response?.status();
}

async function audit(context, run, [name, route]) {
  const page = await context.newPage();
  const errors = [], failed = [];
  page.on('pageerror', e => errors.push(e.message.slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`); });
  page.on('response', r => { const u = new URL(r.url()); if (u.origin === new URL(base).origin && r.status() >= 400 && !(name === 'not-found' && r.request().resourceType() === 'document')) failed.push(`${r.status()} ${u.pathname}`); });
  const record = { engine: run.engine, width: run.width, height: run.height, theme: run.theme, lang: run.lang, name, route };
  try {
    const sep = route.includes('?') ? '&' : '?';
    record.status = await visit(page, run.lang === 'en' ? route : `${route}${sep}lang=${run.lang}`);
    Object.assign(record, await page.evaluate(inspect, { touch: run.width <= 1024, collectColours: !!run.colours }));
    if (run.axe) {
      await page.addScriptTag({ content: axeSource });
      const axe = await page.evaluate(async () => {
        const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
        return res.violations.map(v => ({ id: v.id, impact: v.impact, count: v.nodes.length, nodes: v.nodes.slice(0, 4).map(n => `${n.target.join(' ')} — ${(n.failureSummary || '').split('\n').slice(1, 2).join(' ').slice(0, 160)}`) }));
      });
      record.axe = axe;
    }
    if (run.shots) await page.screenshot({ path: `${output}/shots/${run.engine}-${run.lang}-${run.theme}-${run.width}-${name}.jpg`, fullPage: true, type: 'jpeg', quality: 72, timeout: 30000 }).catch(e => errors.push(`screenshot: ${e.message.slice(0, 80)}`));
  } catch (error) { record.failure = error.message.slice(0, 300); }
  record.errors = [...new Set(errors)].slice(0, 10); record.failed = [...new Set(failed)].slice(0, 10);
  await appendFile(log, JSON.stringify(record) + '\n');
  await page.close().catch(() => {});
  return record;
}

const engines = { chromium, firefox, webkit };
const launch = engine => engines[engine].launch(engine === 'chromium' ? { executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] } : {});
const probe = await launch('chromium');
const found = await discover(probe);
await probe.close();
let routes = mainnetRoutes(found);
if (only.length) routes = routes.filter(([n]) => only.includes(n));
const runs = plan(routes).filter(run => !only.length || run.routes.length);
const filterEngines = (process.env.AUDIT_ENGINES || '').split(',').filter(Boolean);
const selected = filterEngines.length ? runs.filter(r => filterEngines.includes(r.engine)) : runs;
console.log(`discovered ${JSON.stringify(found)}; ${selected.length} runs, ${selected.reduce((n, r) => n + r.routes.length, 0)} page loads`);
const started = Date.now();
for (const engine of Object.keys(engines)) {
  const mine = selected.filter(r => r.engine === engine);
  if (!mine.length) continue;
  const browser = await launch(engine);
  for (const run of mine) {
    const context = await browser.newContext({ viewport: { width: run.width, height: run.height }, colorScheme: run.theme, bypassCSP: true, hasTouch: run.width <= 1024, ...(engine !== 'firefox' && run.width <= 1024 ? { isMobile: true } : {}), reducedMotion: 'reduce' });
    // Playwright's WebKit reports itself offline, which hides every live value.
    if (engine === 'webkit') await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'onLine', { get: () => true }));
    const queue = [...run.routes];
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => { while (queue.length) await audit(context, run, queue.shift()); }));
    await context.close();
    console.log(`${engine} ${run.width}x${run.height} ${run.theme} ${run.lang}: ${run.routes.length} pages (${Math.round((Date.now() - started) / 1000)} s)`);
  }
  await browser.close();
}
console.log(`done in ${Math.round((Date.now() - started) / 60000)} min → ${log}`);
