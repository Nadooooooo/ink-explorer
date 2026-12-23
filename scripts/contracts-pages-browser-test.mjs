// The verified contracts, the contract tab, the verification form and the search, in a browser,
// against a server whose index is closed (INK_INDEX=off, or closed for real).
//   BASE_URL=http://127.0.0.1:4315 [PREFIX=/testnet] node scripts/contracts-pages-browser-test.mjs
// ADDRESS_FIXTURE=1 answers the address profile, for a server that cannot give it yet.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";

const base = process.env.BASE_URL || "http://127.0.0.1:4315", prefix = process.env.PREFIX || "", out = process.env.CONTRACTS_OUTPUT || "reports/contracts-20261223/browser";
const network = prefix ? "sepolia" : "mainnet";
const WETH = "0x4200000000000000000000000000000000000006", BRIDGE = "0x4200000000000000000000000000000000000010", TREASURY = "0x4200000000000000000000000000000000000011";
await mkdir(out, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const failures = [], results = [];
const words = {
  en: { list: "Verified contracts", source: "comes from Sourcify", none: "has no source for this contract", send: "sent to Sourcify", known: "tokens, public labels and domains" },
  fr: { list: "Contrats vérifiés", source: "vient de Sourcify", none: "n’a pas la source de ce contrat", send: "envoyées à Sourcify", known: "jetons, étiquettes publiques et domaines" },
};

for (const locale of ["en", "fr"]) for (const [size, viewport] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
  const context = await browser.newContext({ viewport, hasTouch: size === "phone", isMobile: size === "phone" }), page = await context.newPage(), text = words[locale];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", entry => { if (entry.type() === "error" && !/Failed to load resource/.test(entry.text())) errors.push(entry.text()); });
  if (process.env.ADDRESS_FIXTURE) await context.route(/\/api\/explorer\/addresses\/0x[\da-f]{40}$/i, route => {
    const hash = new URL(route.request().url()).pathname.split("/").at(-1);
    return route.fulfill({ headers: { "x-ink-data-status": "fresh", "x-ink-data-fetched-at": new Date().toISOString() }, json: { hash, is_contract: true, is_verified: hash === WETH, name: null, coin_balance: "0", implementations: [], proxy_type: null, token: null, metadata: null, private_tags: [], public_tags: [], watchlist_names: [] } });
  });
  const open = async path => { await page.goto(`${base}${prefix}${path}${path.includes("?") ? "&" : "?"}lang=${locale}`, { waitUntil: "domcontentloaded" }); };
  const step = async (name, run) => {
    try {
      await run();
      const main = await page.locator("main").innerText();
      assert.ok(!/\bundefined\b|\bNaN\b|\[object/.test(main.replace(/contract[\s\S]*?pragma[\s\S]*/, "")), "a broken label");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "the page scrolls sideways");
      results.push(name);
    } catch (error) { failures.push(`${network} ${locale} ${size} ${name}: ${error.message.split("\n")[0]}`); }
    await page.screenshot({ path: `${out}/${network}-${locale}-${size}-${name}.png` });
  };

  await step("list", async () => {
    await open("/verified-contracts");
    await page.locator(".contract-card").first().waitFor();
    assert.equal(await page.locator(".contract-card").count(), 24);
    assert.match(await page.locator("main").innerText(), new RegExp(`${text.list}[\\s\\S]*${text.source}`));
    const first = await page.locator(".contract-card").first().getAttribute("href");
    await page.locator(".pagination button").last().click();
    await page.waitForFunction(href => { const card = document.querySelector(".contract-card"); return card && card.getAttribute("href") !== href; }, first);
  });
  if (!prefix) await step("weth-source", async () => {
    await open(`/address/${WETH}?tab=contract`);
    await page.locator(".contract-source .source-file").first().waitFor();
    assert.ok(await page.locator(".contract-source .source-file").count() > 10);
    assert.equal(await page.locator('.contract-source a[href^="https://repo.sourcify.dev/"]').count(), 1);
  });
  await step("unverified", async () => {
    await open(`/address/${BRIDGE}?tab=contract`);
    await page.locator(".contract-source .source-note").first().waitFor();
    assert.match(await page.locator(".contract-source").innerText(), new RegExp(text.none));
  });
  const readable = prefix ? null : WETH;
  if (readable) await step("read", async () => {
    await open(`/address/${readable}?tab=read`);
    const method = page.locator(".contract-method").filter({ hasText: "totalSupply" });
    await method.locator("summary").first().click();
    await method.locator("button.primary-action").click();
    await method.locator(".contract-result").waitFor();
    assert.match(await method.locator(".contract-result").innerText(), /uint256\): "\d+"/);
  });
  if (!prefix) await step("proxy-read", async () => {
    // The proxy itself is not verified; its implementation is.
    await open(`/address/${BRIDGE}?tab=read`);
    const method = page.locator(".contract-method").filter({ hasText: "l1TokenBridge" });
    await method.locator("summary").first().click();
    await method.locator("button.primary-action").click();
    await method.locator(".contract-result").waitFor();
    assert.match(await method.locator(".contract-result").innerText(), /0x[\da-f]{40}/i);
  });
  if (!prefix) await step("write", async () => {
    await open(`/address/${WETH}?tab=write`);
    await page.locator(".contract-method").filter({ hasText: "deposit()" }).waitFor();
    assert.ok(await page.locator(".contract-method").count() >= 5);
  });
  await step("verify", async () => {
    await open(`/contract-verification?address=${TREASURY}`);
    await page.locator(".explorer-form").waitFor();
    assert.match(await page.locator(".verification-destination").innerText(), new RegExp(text.send));
    assert.ok(await page.locator(".explorer-form select").first().locator('option[value="solidity-metadata"]').count());
  });
  await step("verify-metadata", async () => {
    await page.locator(".explorer-form select").first().selectOption("solidity-metadata");
    const content = "contract A {}";
    await page.locator('.explorer-form input[type="file"]').setInputFiles([{ name: "metadata.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ compiler: { version: "0.8.28" }, settings: { compilationTarget: { "A.sol": "A" } }, sources: { "A.sol": { keccak256: "0x00" } } })) }, { name: "A.sol", mimeType: "text/plain", buffer: Buffer.from(content) }]);
    await page.waitForFunction(() => document.querySelector(".explorer-form textarea")?.value.includes("compilationTarget"));
    await page.locator('.explorer-form input[type="checkbox"]').check();
    // The file does not have the hash the metadata names: refused by this server, before Sourcify.
    const answer = page.waitForResponse(response => response.url().endsWith("/api/verification/submit"));
    await page.locator('.explorer-form button[type="submit"]').click();
    assert.equal((await (await answer).json()).message, "verificationSourcesMissing");
    const feedback = page.locator('.explorer-feedback[role="status"]');
    await feedback.waitFor();
    assert.match(await feedback.innerText(), /A\.sol/);
    assert.ok(!/verification[A-Z]/.test(await feedback.innerText()), "an untranslated message");
  });
  await step("search-name", async () => {
    await open("/search?q=zzzznotatoken");
    await page.locator(".search-scope").waitFor();
    assert.match(await page.locator(".search-scope").innerText(), new RegExp(text.known));
  });
  await step("search-domain", async () => {
    await open("/search?q=vitalik.eth");
    await page.locator(".search-results a").first().waitFor();
    assert.match(await page.locator(".search-results a").first().getAttribute("href"), /\/address\/0xd8dA6BF2/);
  });
  await step("search-address", async () => {
    await open(`/search?q=${WETH}`);
    await page.locator(".search-results a").first().waitFor();
    assert.equal(await page.locator(".search-scope").count(), 0);
  });
  await step("search-box", async () => {
    const block = await (await fetch(`${base}${prefix}/api/search?q=1000`)).json();
    await page.locator(".global-search input").first().fill(block.items[0].block_hash);
    await page.locator(".global-search input").first().press("Enter");
    await page.waitForURL(new RegExp(`/block/${block.items[0].block_hash}`));
  });
  if (errors.length) failures.push(`${network} ${locale} ${size} console: ${[...new Set(errors)].join(" | ").slice(0, 500)}`);
  await context.close();
}
await browser.close();
console.log(`${results.length} steps passed, ${failures.length} failed`);
for (const failure of failures) console.log(`FAIL ${failure}`);
process.exitCode = failures.length ? 1 : 0;
