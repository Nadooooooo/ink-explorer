// Home, Blocks and Block pages with the index closed, on a running preview:
//   BASE_URL=http://127.0.0.1:4311 node scripts/node-chain-pages-test.mjs
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";

const base = (process.env.BASE_URL || "http://127.0.0.1:4311").replace(/\/$/, "");
const output = process.env.OUTPUT || "reports/chain-20261223";
// Far older than what our node keeps receipts for.
const OLD_BLOCK = process.env.OLD_BLOCK || "30000000";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const checks = [];
const pass = name => { checks.push(name); console.log(`PASS ${name}`); };

async function review(size, viewport, lang) {
  const context = await browser.newContext({ viewport, hasTouch: size === "phone", isMobile: size === "phone" });
  const page = await context.newPage(), errors = [], tag = `${size}-${lang}`, query = lang === "en" ? "" : `?lang=${lang}`;
  page.on("console", message => { if (message.type() === "error") errors.push(`${message.text()} ${message.location().url}`); });
  page.on("pageerror", error => errors.push(String(error)));
  const settled = async name => {
    const text = await page.locator("main").innerText();
    assert.ok(!/undefined|NaN|\[object/.test(text), `${name}: a value is broken`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: wider than the screen`);
    await page.screenshot({ path: `${output}/${tag}-${name}.png` });
  };

  assert.equal((await page.goto(`${base}/${query}`)).status(), 200);
  await page.locator(".home-chart-slot .chart-wrap, .home-chart-slot svg").first().waitFor();
  await page.locator(".home-activity-panel[data-feed-active=true] .block-row:not(.home-block-placeholder), .home-activity-panel[data-feed-active=true] .tx-row:not(.home-tx-placeholder)").first().waitFor();
  await page.waitForFunction(() => !/N\/A/.test(document.querySelector(".metric-grid")?.innerText || "N/A") && !document.querySelector(".metric-grid .pending-value"));
  assert.ok(!/N\/A/.test(await page.locator(".signal-main").innerText()), "the chart head states its values");
  await settled("home"); pass(`${tag}: every home tile and the daily chart have values`);

  assert.equal((await page.goto(`${base}/blocks${query}`)).status(), 200);
  const heights = async () => (await page.locator(".block-row .block-height a[href*='/block/']").evaluateAll(links => links.map(link => Number(link.getAttribute("href").match(/\/block\/(\d+)/)[1]))));
  await page.waitForFunction(() => document.querySelectorAll(".block-row").length >= 50);
  assert.equal(await page.locator(".ledger-history-notice").count(), 0, "no alert about older results");
  await settled("blocks");
  let previous = Infinity;
  for (let step = 1; step <= 3; step++) {
    const before = (await heights()).at(-1);
    await page.locator(".pagination button").last().click();
    await page.waitForFunction(floor => { const link = document.querySelector(".block-row .block-height a"); return link && Number(link.getAttribute("href").match(/\/block\/(\d+)/)[1]) < floor; }, before);
    const shown = await heights();
    assert.equal(shown[0], before - 1, "the next page follows the last row");
    assert.ok(shown.every((height, index) => !index || height === shown[index - 1] - 1) && shown[0] < previous); previous = shown.at(-1);
  }
  assert.equal(await page.locator(".ledger-history-notice, [role=alert]").count(), 0);
  await settled("blocks-page-4"); pass(`${tag}: the block list pages without a gap and without an alert`);

  for (const [name, id] of [["recent", previous], ["old", OLD_BLOCK]]) {
    assert.equal((await page.goto(`${base}/block/${id}${query}`)).status(), 200);
    await page.locator(".block-definitions").waitFor();
    const record = await page.evaluate(async path => (await fetch(path)).json(), `${base}/api/explorer/blocks/${id}`);
    assert.ok((await page.locator(".block-definitions").innerText()).includes(record.hash));
    assert.ok(/ETH/.test(await page.locator(".block-definitions").innerText()), "the fees are stated");
    await settled(`block-${name}`);
    await page.locator(".detail-count-link").click();
    await page.locator(".block-transactions .tx-row").first().waitFor();
    assert.equal(await page.locator(".block-transactions .tx-row").count(), Math.min(50, record.transactions_count));
    await settled(`block-${name}-transactions`);
  }
  pass(`${tag}: a recent and an old block show their record and transactions`);
  assert.deepEqual(errors, []); pass(`${tag}: no console error`);
  await context.close();
}
try {
  for (const lang of ["en", "fr"]) {
    await review("desktop", { width: 1366, height: 900 }, lang);
    await review("phone", { width: 390, height: 844 }, lang);
  }
} finally { await browser.close(); }
console.log(`Node chain pages passed: ${checks.length} checks.`);
