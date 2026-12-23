// The address page while the index is closed: what our node knows, and one calm sentence for the rest.
// Answers are fixtures in the shape of server/node/addresses.mjs; only the built site comes from BASE_URL.
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { ignoreDocumentRecord } from "./fixture-live.mjs";

// The site's own files import each other without an extension.
registerHooks({ resolve(name, context, next) { try { return next(name, context); } catch (error) { if (name.startsWith(".") && !/\.[a-z]+$/.test(name)) return next(`${name}.ts`, context); throw error; } } });
const { message } = await import("../src/i18n.ts");

const base = process.env.BASE_URL || "http://127.0.0.1:4313";
const account = `0x${"1".repeat(40)}`, contract = `0x${"2".repeat(40)}`, asset = `0x${"4".repeat(40)}`, hash = `0x${"a".repeat(64)}`;
const token = { address_hash: asset, name: "Sample", symbol: "SMP", decimals: "18", type: "ERC-20", icon_url: null, exchange_rate: "2", total_supply: "1", holders_count: null };
const windowRead = { from_block: 100, to_block: 9999, blocks: 9900, from_timestamp: "2026-12-23T05:00:00.000Z", to_timestamp: "2026-12-23T08:00:00.000Z" };
const node = { _ink_source: "node" };
function answer(path) {
  const [, address, section = ""] = /addresses\/(0x[\da-f]{40})(?:\/([\w-]+))?$/i.exec(path) || [];
  const code = address === contract, party = value => ({ hash: value, is_contract: value === contract, name: null });
  if (!address) return undefined;
  if (!section) return { hash: address, is_contract: code, name: code ? "Sample" : null, token: code ? token : null, proxy_type: code ? "eip1967" : null, implementations: code ? [{ address_hash: asset, name: null }] : [], coin_balance: null, exchange_rate: "2500", is_verified: null, creator_address_hash: null, nonce: "12", code_size: code ? 2865 : 0, ...node };
  if (section === "counters") return { transactions_count: null, token_transfers_count: null, gas_usage_count: null, validations_count: null, transactions_sent: code ? null : "12", ...node };
  const held = [{ token, token_id: null, token_instance: null, value: "3000000000000000000", ...node }];
  if (section === "token-balances") return code ? [] : held;
  if (section === "tokens") return { items: code ? [] : held, next_page_params: null, ...node, _ink_scope: { checked: 151, unread: 1, faked: 2, beyond: 0, block_number: 9999 } };
  if (section === "token-transfers") return { items: code ? [] : [{ block_hash: hash, block_number: 9000, from: party(account), to: party(contract), log_index: 1, method: null, timestamp: "2026-12-23T07:00:00.000Z", token, token_type: "ERC-20", total: { decimals: "18", value: "5" }, transaction_hash: hash, type: "token_transfer", ...node }], next_page_params: null, ...node, _ink_window: windowRead };
  if (section === "logs") return { items: [], next_page_params: null, ...node, _ink_window: windowRead };
  return undefined;
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
let checks = 0;
try {
  for (const [width, height, locale] of [[1366, 900, "en"], [1366, 900, "fr"], [390, 844, "en"], [390, 844, "fr"]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 500 });
    const t = key => message(locale, key), errors = [];
    await ignoreDocumentRecord(context);
    let index = "closed";
    await context.route("**/api/**", route => {
      const url = new URL(route.request().url()), fresh = { "x-ink-data-status": "fresh", "x-ink-data-fetched-at": new Date().toISOString(), date: new Date().toUTCString() };
      if (url.pathname === "/api/sources") return route.fulfill({ headers: fresh, json: { node: { source: "node", head: 9999, synced: true }, index: { state: index, reason: index === "open" ? null : "challenge" } } });
      if (url.pathname.endsWith("/check")) return route.fulfill({ headers: fresh, json: null });
      if (/\/approvals\/0x[\da-f]{40}\/events$/.test(url.pathname)) return route.fulfill({ headers: fresh, json: { chainId: 57073, owner: account, items: [], from: 0, through: 9999, snapshot: 9999, next: null, complete: false, partial: true, source: "node", window: windowRead, pairs: { tokens: 100, spenders: 10, checked: 1000 } } });
      const value = url.pathname.startsWith("/api/explorer/") ? answer(url.pathname) : undefined;
      return value === undefined ? route.fulfill({ status: 503, json: { error: "indexUnavailable", reason: "challenge" } }) : route.fulfill({ headers: fresh, json: value });
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    const open = async (address, tab, ready) => {
      await page.goto(`${base}/address/${address}?lang=${locale}${tab ? `&tab=${tab}` : ""}`, { waitUntil: "domcontentloaded" });
      await page.locator(".address-summary").waitFor();
      await page.locator(ready).first().waitFor();
      const seen = await page.evaluate(() => ({ text: document.querySelector("main").innerText, overflow: document.documentElement.scrollWidth - innerWidth, alerts: document.querySelectorAll("main [role=alert]").length, notes: document.querySelectorAll("main .node-scope").length }));
      assert.equal(seen.overflow, 0, `${tab || "overview"} ${width}: no sideways scrolling`);
      assert(!/undefined|NaN|\[object|\{\w+\}/.test(seen.text), seen.text);
      checks++;
      return seen;
    };
    let seen = await open(account, "", ".address-index-gap");
    assert.equal(await page.locator(".section-picker select").inputValue(), "overview", "the page opens on what is known");
    assert(seen.text.includes(t("addressSent")) && seen.text.includes(t("addressIndexGap")));
    assert.equal(seen.alerts, 0);
    // The sections only the index fills say so before the click, in words and not by colour alone.
    const only = ["transactions", "history", "userops", "nft", "internal-transactions"], marked = () => page.evaluate(words => ({
      options: [...document.querySelectorAll(".section-picker option")].filter(option => option.textContent.includes(words)).map(option => option.value),
      tabs: [...document.querySelectorAll(".section-navigation .tab-unavailable")].filter(tab => tab.textContent.includes(words) && tab.title && tab.querySelector("svg")).length,
    }), t("tabUnavailable"));
    await page.locator(".section-navigation .tab-unavailable").first().waitFor({ state: "attached" });
    assert.deepEqual(await marked(), { options: only, tabs: only.length });
    index = "open";
    await open(account, "", ".address-summary");
    await page.waitForTimeout(500);
    assert.deepEqual(await marked(), { options: [], tabs: 0 }, "nothing is marked while the index answers");
    index = "closed";
    seen = await open(contract, "", ".address-index-gap");
    assert(seen.text.includes(t("addressCodeSize")) && seen.text.includes("EIP-1967") && seen.text.includes(t("contractIndexGap")));
    assert(!seen.text.includes(t("addressSent")), "a contract sends no transaction");
    seen = await open(account, "tokens", ".asset-row");
    assert.equal(seen.notes, 1);
    assert((await open(contract, "tokens", ".account-inventory .empty")).text.includes(t("nodeHoldingsEmpty")));
    for (const [tab, ready] of [["token-transfers", ".generic-row"], ["logs", ".address-activity .empty"]]) assert.deepEqual([(seen = await open(account, tab, ready)).notes, seen.alerts], [1, 0], tab);
    // What only the index knows: one message, not one per request behind it.
    for (const tab of ["transactions", "history", "userops", "nft", "internal-transactions"]) assert.equal((await open(account, tab, "main [role=alert], main .error-state")).alerts <= 1, true, tab);
    seen = await open(account, "approvals", ".approvals-page .node-scope");
    assert(seen.text.includes(t("approvalNodeNone")) && !seen.text.includes(t("approvalScope")));
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(`PASS ${checks} address views with the index closed`);
} finally { await browser.close(); }
