import assert from "node:assert/strict";
import { chromium } from "playwright-core";

// Reads a running site whose index may be closed: BASE_URL=http://127.0.0.1:4312 node scripts/node-transactions-browser-test.mjs
const base = process.env.BASE_URL || "http://127.0.0.1:4188";
const json = async path => { const response = await fetch(`${base}/api/explorer/${path}`); assert.equal(response.status, 200, path); return response.json(); };
const recent = (await json("transactions")).items.at(-1);
const old = (await json(`transactions?block_number=${recent.block_number - 1_000_000}&index=0`)).items.find(row => row.type !== 126);
const browser = await chromium.launch({ args: ["--no-sandbox"] });
try {
  for (const [width, height] of [[1366, 900], [390, 844]]) for (const lang of ["en", "fr"]) {
    const context = await browser.newContext({ viewport: { width, height } }), page = await context.newPage(), failures = [], refused = new Set();
    page.on("pageerror", error => failures.push(error.message));
    page.on("response", response => { if (response.status() >= 400) refused.add(`${response.status()} ${new URL(response.url()).pathname}`); });
    const open = async path => {
      const response = await page.goto(`${base}${path}${path.includes("?") ? "&" : "?"}lang=${lang}`);
      assert.equal(response.status(), 200, path);
    };
    const sound = async where => {
      const state = await page.evaluate(() => ({ text: document.querySelector("main").innerText, over: document.documentElement.scrollWidth - innerWidth }));
      assert.doesNotMatch(state.text, /undefined|NaN|\[object|oldResultsUnavailable/, where);
      assert.ok(state.over <= 0, `${where} overflows by ${state.over}px`);
    };
    const links = "main a[href*='/tx/0x']";
    await open("/txs"); await page.waitForSelector(links);
    // The first page is live: its rows are read in the same turn as the click that leaves it.
    const all = new Set();
    for (let step = 1; step <= 3; step++) {
      // Live rows can precede the list itself; the next page is offered once the list has answered.
      await page.waitForSelector("main button:has(.lucide-chevron-right):not([disabled])");
      const answered = page.waitForResponse(response => /\/api\/explorer\/transactions\?/.test(response.url()));
      answered.catch(() => {}); // A failed check below closes the page first; its own message must be the one shown.
      const shown = await page.evaluate(selector => {
        const rows = [...new Set([...document.querySelectorAll(selector)].map(link => link.getAttribute("href").match(/0x[\da-f]{64}/i)[0]))];
        document.querySelector("main button:has(.lucide-chevron-right)").click();
        return rows;
      }, links);
      assert.ok(shown.length >= 50 && shown.every(hash => !all.has(hash)), `page ${step}: ${shown.length} rows, ${shown.filter(hash => all.has(hash)).length} already seen`);
      shown.forEach(hash => all.add(hash));
      const [first] = (await (await answered).json()).items;
      await page.waitForSelector(`main a[href*='/tx/${first.hash}']`);
    }
    await sound("/txs");
    for (const hash of [recent.hash, old.hash]) {
      await open(`/tx/${hash}`); await page.waitForSelector(`main a[href*='/block/']`); await sound(`/tx/${hash}`);
      for (const tab of ["transfers", "flows", "userops", "logs", "input", "l2"]) { await open(`/tx/${hash}?tab=${tab}`); await page.waitForTimeout(1200); await sound(tab); }
    }
    assert.deepEqual(failures, []);
    console.log(`${width}px ${lang}: ${all.size} transactions over three pages, a fourth opened, details sound; refused reads: ${[...refused].join(", ") || "none"}`);
    await context.close();
  }
} finally { await browser.close(); }
