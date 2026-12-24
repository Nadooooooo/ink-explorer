import assert from "node:assert/strict";
import { test } from "node:test";
import { createSearch, searchQuery } from "../server/search-query.mjs";

const HASH = `0x${"a1".repeat(32)}`, OTHER = `0x${"b2".repeat(32)}`, TOKEN = `0x${"11".repeat(20)}`, WALLET = `0x${"22".repeat(20)}`;
const token = (symbol, name, address = TOKEN) => ({ address_hash: address, name, symbol, decimals: "18", type: "ERC-20", icon_url: null, exchange_rate: "2", total_supply: "5", holders_count: null, circulating_market_cap: null, volume_24h: null });
const block = { hash: OTHER, number: "0x3e8", timestamp: "0x67531c33" };

function search({ tokens = [], tags, open = false, indexed, names = [], node = {}, tokensDown = false } = {}) {
  const asked = [];
  const local = async (method, params) => {
    if (node.down) throw new Error("node down");
    if (method === "eth_getCode") return params[0].toLowerCase() === TOKEN ? "0x60" : "0x";
    if (method === "eth_getBlockByNumber") return params[0] === block.number ? block : null;
    if (method === "eth_getBlockByHash") return params[0].toLowerCase() === OTHER ? block : null;
    return params[0].toLowerCase() === HASH ? { hash: HASH, blockNumber: block.number } : null;
  };
  const run = createSearch({ chainId: 57073, cached: (_key, _ttl, load) => load(), explorerApi: "https://index/api/v2", dataDir: "/data", indexSource: { usable: (_url, options = {}) => open === "scarce" ? !options.optional : open },
    chain: { local, batch: async calls => { if (node.down) throw new Error("node down"); return Promise.all(calls.map(([method, params]) => local(method, params))); } },
    tokens: { list: async () => { if (tokensDown) throw new Error("tokens down"); return tokens; }, get: async address => tokens.find(item => item.address_hash === address.toLowerCase()) || null },
    communityTags: { enrich: async profile => tags?.[profile.hash.toLowerCase()] ? { ...profile, metadata: { tags: tags[profile.hash.toLowerCase()] } } : profile },
    sourcify: { summary: async address => address.toLowerCase() === TOKEN ? { name: "Vault" } : null },
    readText: async () => { if (!tags) throw Object.assign(new Error("none"), { code: "ENOENT" }); return JSON.stringify(tags); },
    fetchJson: async url => { asked.push(url); if (url.startsWith("https://bens")) { if (names instanceof Error) throw names; return { items: names }; } if (indexed instanceof Error) throw indexed; return indexed; } });
  return { ask: (q, extra = {}) => run(searchQuery(new URLSearchParams({ q, ...extra })), undefined), asked };
}

test("an address: contract, token, public label, and whether its source is known", async () => {
  const { ask, asked } = search({ tokens: [token("VLT", "Vault token")] });
  const { items, _ink_scope } = await ask(TOKEN);
  assert.deepEqual(items.map(item => item.type), ["token", "address"]);
  assert.equal(items[1].is_smart_contract_address, true); assert.equal(items[1].is_smart_contract_verified, true); assert.equal(items[1].name, "Vault token"); assert.equal(_ink_scope, undefined);
  const wallet = (await search({ tags: { [WALLET]: [{ name: "Bridge", slug: "b", tagType: "name" }] } }).ask(WALLET)).items;
  assert.deepEqual(wallet.map(item => [item.type, item.name, item.is_smart_contract_address, item.is_smart_contract_verified]), [["address", "Bridge", false, false]]);
  assert.equal(asked.length, 0);
});

test("the node down leaves an address findable, without saying what it is", async () => {
  const [item] = (await search({ node: { down: true } }).ask(WALLET)).items;
  assert.equal(item.address_hash.toLowerCase(), WALLET); assert.equal(item.is_smart_contract_address, null); assert.equal(item.is_smart_contract_verified, null);
});

test("a transaction and a block are told apart by the node, and the index is not asked", async () => {
  const { ask, asked } = search({ open: true });
  const transaction = await ask(HASH), found = await ask(OTHER), height = await search().ask("1000");
  assert.deepEqual([transaction.items[0].type, transaction.items[0].transaction_hash, transaction.items[0].timestamp], ["transaction", HASH, "2024-12-06T15:45:55.000000Z"]);
  assert.deepEqual([found.items[0].type, found.items[0].block_number], ["block", 1000]); assert.equal(height.items[0].block_hash, OTHER);
  assert.equal(asked.length, 0);
});

test("an unknown hash is empty; it can be a user operation when the index is open; a silent node is an error", async () => {
  const unknown = `0x${"c3".repeat(32)}`;
  assert.deepEqual((await search().ask(unknown)).items, []);
  const operation = { items: [{ type: "user_operation", user_operation_hash: unknown }], next_page_params: null };
  assert.deepEqual(await search({ open: true, indexed: operation }).ask(unknown), operation);
  assert.deepEqual((await search({ open: true, indexed: new Error("503") }).ask(unknown)).items, []);
  await assert.rejects(search({ node: { down: true } }).ask(unknown), /node down/);
});

test("names: the exact symbol first, then the most liquid; the limit is stated", async () => {
  const at = index => `0x${String(index).repeat(40)}`;
  const tokens = [token("SUPERUSD", "Super", at(3)), token("USDT0", "Tether", at(4)), token("USD", "Dollar", at(5)), { ...token("USDX", "Bad"), address_hash: "0x1" }];
  const { items, _ink_scope } = await search({ tokens, tags: { [WALLET]: [{ name: "USD desk", slug: "s", tagType: "name" }] } }).ask("usd");
  assert.deepEqual(items.map(item => item.symbol ?? item.name), ["USD", "USDT0", "SUPERUSD", "USD desk"]);
  assert.equal(items.at(-1).type, "metadata_tag"); assert.equal(_ink_scope, "known");
});

test("a symbol written with special letters is found by the plain ones, and the other way round", async () => {
  const { ask } = search({ tokens: [token("USD₮0", "USD₮0"), token("café", "Café", OTHER.slice(0, 42))] });
  for (const query of ["usdt", "USDT0", "usd₮0"]) assert.equal((await ask(query)).items[0]?.symbol, "USD₮0", query);
  assert.equal((await ask("cafe")).items.length, 1);
  assert.deepEqual((await ask("\u0301")).items, [], "a lone accent is not a search for everything");
});

test("long results page without the index", async () => {
  const tokens = Array.from({ length: 70 }, (_, index) => token(`T${index}`, "Test", `0x${(index + 1).toString(16).padStart(40, "0")}`));
  const { ask, asked } = search({ tokens });
  const first = await ask("test"), next = await ask("test", Object.fromEntries(Object.entries(first.next_page_params).map(([key, value]) => [key, String(value)])));
  assert.equal(first.items.length, 50); assert.equal(next.items.length, 20); assert.equal(next.next_page_params, null); assert.equal(asked.length, 0);
  assert.deepEqual((await ask("test", { next_page_params_type: "known", items_count: "-1" })).items, []);
});

test("a domain is resolved by the names service; its failure is not an empty result", async () => {
  const names = [{ name: "alice.eth", resolved_address: { hash: WALLET }, expiry_date: "2030-01-01T00:00:00Z", protocol: { id: "ens", short_name: "ENS" } }, { name: "" }, null];
  const { items } = await search({ names }).ask("alice.eth");
  assert.equal(items.length, 1); assert.equal(items[0].type, "ens_domain"); assert.equal(items[0].address_hash.toLowerCase(), WALLET); assert.equal(items[0].ens_info.name, "alice.eth");
  await assert.rejects(search({ names: new Error("names down") }).ask("alice.eth"), /names down/);
  assert.equal((await search({ names: new Error("names down"), tokens: [token("alice.eth", "Alice")] }).ask("alice.eth")).items.length, 1);
  const { ask, asked } = search(); for (const query of ["a b.eth", "http://a.eth/x", "alice"]) await ask(query); assert.equal(asked.length, 0);
});

test("a names service or an index that does not answer is not a silent node", async () => {
  const { fromOwnNode, publicFailure } = await import("../server/public-failure.mjs");
  const answer = async read => fromOwnNode(read).then(() => assert.fail("answered"), error => publicFailure(error));
  const late = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  for (const cause of [new TypeError("fetch failed"), late]) {
    assert.deepEqual(await answer(() => search({ names: cause }).ask("someone.eth")), { status: 502, body: { error: "Data source unavailable" }, headers: {} });
    assert.equal((await answer(() => search({ open: true, indexed: cause }).ask("ink", { items_count: "50" }))).status, 502);
  }
  assert.deepEqual((await answer(() => search({ names: "unreadable" }).ask("someone.eth"))).body, { error: "Data source unavailable" });
  assert.deepEqual((await answer(async () => { throw late; })).body, { error: "nodeUnavailable" }, "the node's own silence keeps its name");
});

test("an open index completes names without duplicates, and its pages stay its own", async () => {
  const mine = token("WETH", "Wrapped"), indexed = { items: [{ type: "token", address_hash: TOKEN.toUpperCase().replace("0X", "0x"), name: "Wrapped" }, { type: "contract", address_hash: WALLET, name: "WethHelper" }], next_page_params: { "token[name]": "x" } };
  const tagged = { [WALLET]: [{ name: "Weth desk", slug: "s", tagType: "name" }] };
  const { ask, asked } = search({ open: true, indexed, tokens: [mine], tags: tagged });
  const value = await ask("weth");
  assert.deepEqual(value.items.map(item => item.type), ["metadata_tag", "token", "contract"]); assert.deepEqual(value.next_page_params, indexed.next_page_params); assert.equal(value._ink_scope, undefined);
  assert.equal(await ask("weth", { "token[name]": "x" }), indexed); assert.equal(asked.length, 2);
  const failed = await search({ open: true, indexed: new Error("500"), tokens: [mine] }).ask("weth");
  assert.equal(failed.items.length, 1); assert.equal(failed._ink_scope, "known");
});

test("the last credits are kept for names", async () => {
  const { ask, asked } = search({ open: "scarce", indexed: { items: [], next_page_params: null } });
  await ask(WALLET); assert.equal(asked.length, 0); await ask("weth"); assert.equal(asked.length, 1);
});

test("nothing found while a source failed is not an empty result", async () => {
  await assert.rejects(search({ tokensDown: true }).ask("weth"), /tokens down/);
});

test("the query is bounded", () => {
  assert.equal(searchQuery(new URLSearchParams("q=a&q=b")), null); assert.equal(searchQuery(new URLSearchParams("q=a&url=http://x")), null);
  assert.equal(searchQuery(new URLSearchParams({ q: ` ${"x".repeat(300)}` })).get("q").length, 140);
});
