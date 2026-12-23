// The Tokens list, token pages and an NFT page on a preview whose index is closed.
//   BASE_URL=http://127.0.0.1:4314 SHOTS=reports/tokens env -u NODE_ENV node scripts/token-node-browser-test.mjs
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";

const base = (process.env.BASE_URL || "http://127.0.0.1:4314").replace(/\/$/, ""), shots = process.env.SHOTS;
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
if (shots) await mkdir(shots, { recursive: true });
const api = async path => (await fetch(`${base}/api/explorer/${path}`)).json();
const list = await api("tokens"), collections = await api("tokens?type=ERC-721"), multi = await api("tokens?type=ERC-1155");
const thin = (await api("tokens?sort=volume_24h")).items.find(token => token.exchange_rate === null);
assert.equal(list._ink_source, "node", "the index of this preview must be closed");
const WETH = "0x4200000000000000000000000000000000000006";
let owned, enumerable;
for (const token of collections.items) {
  const inventory = await api(`tokens/${token.address_hash}/instances`);
  if (inventory.items?.length) { enumerable = token.address_hash; owned = `${token.address_hash}/instance/${inventory.items[0].id}`; break; }
}
const pages = [["list", "/tokens"], ["list-volume", "/tokens?sort=volume_24h&order=desc"], ["list-holders", "/tokens?sort=holders_count&order=desc"], ["list-nft", "/tokens?type=ERC-721"], ["list-none", "/tokens?q=zzzzzzzz"],
  ["weth", `/token/${WETH}`], ["weth-transfers", `/token/${WETH}?tab=transfers`], ["weth-holders", `/token/${WETH}?tab=holders`], ["stable", `/token/${list.items[0]?.address_hash}`],
  thin && ["thin", `/token/${thin.address_hash}`], collections.items[0] && ["nft", `/token/${collections.items[0].address_hash}`],
  enumerable && ["inventory", `/token/${enumerable}?tab=instances`], owned && ["instance", `/token/${owned}`], owned && ["instance-transfers", `/token/${owned}?tab=transfers`], multi.items[0] && ["multi", `/token/${multi.items[0].address_hash}?tab=transfers`],
  process.env.UNLISTED && ["unlisted", `/token/${process.env.UNLISTED}`]].filter(Boolean).filter(([name]) => !only || only.test(name));

const browser = await chromium.launch({ args: ["--no-sandbox"] }), problems = [];
try {
  for (const [device, viewport] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]]) for (const language of ["en", "fr"]) {
    const context = await browser.newContext({ viewport, reducedMotion: "reduce", isMobile: device === "phone", hasTouch: device === "phone" });
    const page = await context.newPage();
    let name = "";
    const report = text => problems.push(`${device} ${language} ${name}: ${text}`);
    page.on("pageerror", error => report(error.message));
    // The browser itself logs every 503 of a holders or inventory read: the page answers those in words.
    page.on("console", message => { if (message.type() === "error" && !/Failed to load resource/.test(message.text())) report(message.text()); });
    for (const [label, path] of pages) {
      name = label;
      const url = new URL(base + path); url.searchParams.set("lang", language);
      const response = await page.goto(url.href, { waitUntil: "domcontentloaded" });
      if (response.status() !== 200) report(`document ${response.status()}`);
      await page.waitForFunction(() => !document.querySelector("main .loading, main .pending-value") && document.querySelector("main .token-row, main .token-hero, main .nft-heading, main .empty, main .error-state"), null, { timeout: 30000 }).catch(() => report("still loading after 30 s"));
      const seen = await page.evaluate(() => ({ text: document.querySelector("main").innerText, wide: document.documentElement.scrollWidth - innerWidth, sort: document.querySelectorAll(".token-directory-filters select")[1]?.value,
        head: [...document.querySelectorAll(".token-table-head > span")].map(cell => cell.innerText.trim()), rows: document.querySelectorAll(".token-row").length }));
      if (/undefined|NaN|\[object|tokenNode|tokenWindow|tokenIndex|\{\w+\}/.test(seen.text)) report(`bad text: ${seen.text.match(/.{0,30}(?:undefined|NaN|\[object|token(?:Node|Window|Index)|\{\w+\}).{0,30}/)[0]}`);
      if (seen.wide > 1) report(`page wider than the screen by ${seen.wide}px`);
      if (label === "list" && !seen.rows) report("no rows");
      if (label === "list-holders" && seen.sort !== "circulating_market_cap:desc") report(`order shown: ${seen.sort}`);
      if (label === "list-volume" && seen.sort !== "volume_24h:desc") report(`order shown: ${seen.sort}`);
      if (label.startsWith("list") && seen.head.some(cell => /Holders|Détenteurs/.test(cell))) report("a holders column without holders");
      if (shots) await page.screenshot({ path: `${shots}/${label}-${device}-${language}.png` });
    }
    await context.close();
  }
} finally { await browser.close(); }
assert.deepEqual(problems, []);
console.log(`ok: ${pages.length} pages, 2 screens, 2 languages (${pages.map(([label]) => label).join(", ")})`);
