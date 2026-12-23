import assert from "node:assert/strict";
import test from "node:test";
import { getAddress } from "ethers";
import { createTokensFamily, selectTokens, transferRows } from "../server/node/tokens.mjs";
import { createAddressesFamily } from "../server/node/addresses.mjs";
import { LOG_WINDOW } from "../server/node/event-logs.mjs";
import { createTransactionsFamily } from "../server/node/transactions.mjs";
import { TRANSFER, TRANSFER_BATCH, TRANSFER_SINGLE } from "../server/node/token-universe.mjs";

const word = value => BigInt(value).toString(16).padStart(64, "0"), uint = value => `0x${word(value)}`;
const address = value => getAddress(`0x${value.toString(16).padStart(40, "0")}`), topic = value => uint(value);
const TOKEN = address(0xabc), HEAD = 50000;
const token = (extra = {}) => ({ address_hash: TOKEN, name: "Alpha", symbol: "ALP", decimals: "18", type: "ERC-20", icon_url: null, exchange_rate: null, total_supply: "100", holders_count: null, circulating_market_cap: null, volume_24h: null, ...extra });
const log = (block, index, extra = {}) => ({ address: TOKEN, blockNumber: `0x${block.toString(16)}`, logIndex: `0x${index.toString(16)}`, blockTimestamp: `0x${(1_700_000_000 + block).toString(16)}`,
  blockHash: uint(block), transactionHash: uint(block * 1000 + index), topics: [TRANSFER, topic(0xa1), topic(0xb2)], data: uint(5), removed: false, ...extra });

function family({ known = [], record = token(), logs = [], code = {}, calls = () => new Error("execution reverted"), usable = false, mode = "instance", metadata = async () => { throw new Error("gone"); }, getLogs } = {}) {
  const asked = [];
  const chain = {
    pruned: error => /pruned/.test(error.message),
    batch: async requests => requests.map(([method, params]) => method === "eth_getCode" ? code[params[0]] ?? "0x" : calls(params[0])),
    local: async (method, params) => {
      if (method === "eth_blockNumber") return `0x${HEAD.toString(16)}`;
      if (method === "eth_getBlockByNumber") return { timestamp: "0x64000000" };
      if (method === "eth_getLogs") { asked.push(params[0]); if (getLogs) return getLogs(params[0]); const from = Number(params[0].fromBlock), to = Number(params[0].toBlock); return logs.filter(item => Number(item.blockNumber) >= from && Number(item.blockNumber) <= to); }
      const value = calls(params[0]); if (value instanceof Error) throw value; return value;
    },
  };
  const made = createTokensFamily({ chain, cached: (_key, _ttl, load) => load(), readNftMetadata: metadata, explorerApi: "https://index/api/v2", metadataMs: 50,
    indexSource: { status: () => ({ mode }), usable: () => usable }, tokens: { floor: 10000, list: async () => known, get: async () => record, current: async () => record } });
  return { asked, ask: (suffix, query = "", error) => made.answer({ suffix, params: new URLSearchParams(query), error }), match: made.match };
}
const status = code => error => error.status === code;

test("filters, orders and pages the list; unknown values come last both ways", () => {
  const list = Array.from({ length: 120 }, (_, place) => token({ address_hash: address(place + 1), name: `Token ${place}`, symbol: place % 2 ? "ODD" : null, exchange_rate: place < 60 ? String(place + 1) : null, type: place < 100 ? "ERC-20" : "ERC-721" }));
  const pick = query => selectTokens(list, new URLSearchParams(query));
  const first = pick("sort=fiat_value&order=desc");
  assert.equal(first.items.length, 50); assert.equal(first.items[0].exchange_rate, "60");
  const second = pick(new URLSearchParams({ sort: "fiat_value", order: "desc", ...first.next_page_params }));
  assert.equal(second.items[0].exchange_rate, "10"); assert.equal(second.items[10].exchange_rate, null);
  const third = pick(new URLSearchParams({ sort: "fiat_value", order: "desc", ...second.next_page_params }));
  assert.equal(third.items.length, 20); assert.equal(third.next_page_params, null);
  assert.equal(new Set([first, second, third].flatMap(page => page.items.map(item => item.address_hash))).size, 120);
  assert.equal(pick("sort=fiat_value&order=asc").items[0].exchange_rate, "1");
  assert.equal(pick("type=ERC-721").items.length, 20);
  assert.equal(pick("q=token 11").items.length, 11);
  assert.equal(pick("q=odd").items.length, 50);
  assert.equal(pick(`q=${address(7)}`).items.length, 1);
  assert.deepEqual(pick("q=nothing"), { sort: "circulating_market_cap", items: [], next_page_params: null });
  assert.equal(pick("sort=holders_count").sort, "circulating_market_cap", "the applied order is stated");
});

test("the list says what it can do, and finds an unlisted token by its address", async () => {
  const { ask } = family({ known: [] });
  const value = await ask("tokens", `q=${TOKEN}`);
  assert.equal(value.items[0].address_hash, TOKEN); assert.equal(value.items[0]._ink_source, "node");
  assert.deepEqual(value._ink_sorts, ["circulating_market_cap", "fiat_value", "volume_24h"]);
});

test("an open index answers what it knows better; a key keeps polled paths on our node", async () => {
  const open = family({ usable: true });
  for (const path of ["tokens", `tokens/${TOKEN}`, `tokens/${TOKEN}/transfers`, `tokens/${TOKEN}/instances/1`]) assert.equal(await open.ask(path), undefined);
  assert.ok(await open.ask(`tokens/${TOKEN}`, "", new Error("index failed")), "answers when the index failed");
  assert.ok(await open.ask("tokens", "source=node&items_count=0"), "keeps its own cursors");
  const paid = family({ usable: true, mode: "keyed", known: [token()] });
  assert.equal((await paid.ask("tokens"))._ink_sorts.at(-1), "holders_count");
  for (const query of ["q=ink", "type=ERC-721", "sort=holders_count"]) assert.equal(await paid.ask("tokens", query), undefined);
  assert.equal(await paid.ask(`tokens/${TOKEN}`), undefined);
  assert.equal(await paid.ask(`tokens/${TOKEN}/transfers`), undefined, "too few recent rows: the index has the history");
  const busy = family({ usable: true, mode: "keyed", logs: Array.from({ length: 60 }, (_, index) => log(HEAD - index, 0)) });
  const page = await busy.ask(`tokens/${TOKEN}/transfers`);
  assert.equal(page.items.length, 50); assert.equal(page._ink_window, undefined);
});

test("transfers: newest first, whole pages without overlap, the window stated", async () => {
  const logs = Array.from({ length: 120 }, (_, index) => log(HEAD - 70 * Math.floor(index / 2), index % 2));
  const { ask, asked } = family({ logs, code: { [address(0xb2)]: "0x6001" } });
  const seen = []; let query = "";
  for (let page = 0; page < 5; page++) {
    const value = await ask(`tokens/${TOKEN}/transfers`, query);
    seen.push(...value.items.map(item => `${item.block_number}:${item.log_index}`));
    assert.deepEqual(value._ink_window, { from_block: HEAD - LOG_WINDOW + 1, to_block: HEAD, blocks: LOG_WINDOW, from_timestamp: "2023-03-02T01:46:40.000000Z" });
    if (!value.next_page_params) break;
    query = String(new URLSearchParams(value.next_page_params));
  }
  assert.equal(seen.length, 120); assert.equal(new Set(seen).size, 120);
  assert.equal(seen[0], `${HEAD}:1`);
  assert.ok(asked.every(filter => Number(filter.fromBlock) >= HEAD - LOG_WINDOW + 1 && filter.address === TOKEN));
  const [row] = (await ask(`tokens/${TOKEN}/transfers`)).items;
  assert.equal(row.to.is_contract, true); assert.equal(row.from.is_contract, false); assert.equal(row.method, null);
  assert.deepEqual(row.total, { decimals: "18", value: "5", ui_multiplier: null });
  assert.equal(row.timestamp, "2023-11-15T12:06:40.000000Z");
  await assert.rejects(ask(`tokens/${TOKEN}/transfers`, "block_number=x&index=1"), status(422));
});

test("a pruned range ends the window; an answer too large is asked in smaller ranges", async () => {
  const pruned = family({ getLogs: filter => { if (Number(filter.fromBlock) < HEAD - 500) throw new Error("pruned history unavailable"); return []; } });
  const value = await pruned.ask(`tokens/${TOKEN}/transfers`);
  assert.deepEqual(value.items, []);
  assert.ok(value._ink_window.blocks >= 400 && value._ink_window.blocks <= 501, String(value._ink_window.blocks));
  const heavy = family({ getLogs: filter => { const from = Number(filter.fromBlock), to = Number(filter.toBlock); if (to - from >= 50) throw new Error("RPC answer too large"); return from <= HEAD && to >= HEAD ? Array.from({ length: 60 }, (_, index) => log(HEAD, index)) : []; } });
  assert.equal((await heavy.ask(`tokens/${TOKEN}/transfers`)).items.length, 50);
  const broken = family({ getLogs: () => { throw new Error("node down"); } });
  await assert.rejects(broken.ask(`tokens/${TOKEN}/transfers`), /node down/);
});

test("reads ERC-20, ERC-721, ERC-1155 single and batch logs, and refuses malformed ones", () => {
  assert.equal(transferRows(log(1, 0))[0].value, "5");
  assert.deepEqual(transferRows(log(1, 0, { topics: [TRANSFER, topic(0), topic(2), uint(77)], data: "0x" })).map(row => [row.from, row.id, row.value]), [[address(0), "77", undefined]]);
  assert.equal(transferRows(log(1, 0, { topics: [TRANSFER_SINGLE, topic(9), topic(1), topic(2)], data: `0x${word(3)}${word(4)}` }))[0].id, "3");
  const batch = ids => `0x${word(64)}${word(64 + 32 * (ids.length + 1))}${word(ids.length)}${ids.map(word).join("")}${word(ids.length)}${ids.map(() => word(1)).join("")}`;
  const topics = [TRANSFER_BATCH, topic(9), topic(1), topic(2)];
  assert.deepEqual(transferRows(log(1, 0, { topics, data: batch([4, 5]) })).map(row => [row.id, row.value, row.place]), [["4", "1", 0], ["5", "1", 1]]);
  for (const extra of [{ topics: [] }, { data: "0x12" }, { removed: true }, { transactionHash: "0x1" }, { topics, data: `0x${word(64)}${word(2n ** 255n)}${word(9)}${word(1)}` }, { topics, data: `0x${word(64)}${word(96)}${word(5000)}${word(0)}` }, { topics: [TRANSFER, `0x${"f".repeat(64)}`, topic(2)] }])
    assert.deepEqual(transferRows(log(1, 0, extra)), []);
});

test("one ERC-1155 id is filtered out of the contract's logs", async () => {
  const single = (block, id) => log(block, 0, { topics: [TRANSFER_SINGLE, topic(9), topic(1), topic(2)], data: `0x${word(id)}${word(2)}` });
  const { ask } = family({ record: token({ type: "ERC-1155", decimals: null }), logs: [single(HEAD, 1), single(HEAD - 5, 2), single(HEAD - 9000, 1)] });
  assert.deepEqual((await ask(`tokens/${TOKEN}/instances/1/transfers`)).items.map(item => item.block_number), [HEAD, HEAD - 9000]);
});

test("what only an index counts is null, holders are declined, a non-token is not found", async () => {
  const { ask, match } = family();
  assert.equal((await ask(`tokens/${TOKEN}/counters`)).transfers_count, null);
  assert.equal((await ask(`tokens/${TOKEN}/instances/1/transfers-count`)).transfers_count, null);
  assert.equal(await ask(`tokens/${TOKEN}/holders`), undefined);
  await assert.rejects(family({ record: null }).ask(`tokens/${TOKEN}`), status(404));
  assert.equal(await family({ record: null, usable: true, mode: "keyed" }).ask(`tokens/${TOKEN}/instances/1`), undefined);
  assert.equal(match("token-transfers"), false); assert.equal(match(`tokens/${TOKEN}`), true);
});

test("the profile states supply burned as the contract does", async () => {
  const value = await family({ calls: ({ data }) => data.startsWith("0x70a08231") ? uint(data.endsWith("dead") ? 7 : 0) : new Error("execution reverted") }).ask(`tokens/${TOKEN}`);
  assert.equal(value.burned_supply, "7"); assert.equal(value.calculated_circulating_supply, "93"); assert.equal(value.holders_count, null);
});

test("an instance states its owner even when its metadata host is silent; an unminted id is not found", async () => {
  const cats = token({ type: "ERC-721", decimals: null }), owner = address(0xb2);
  const calls = ({ data }) => data === `0x6352211e${word(1)}` ? uint(0xb2) : new Error("execution reverted");
  const silent = await family({ record: cats, calls, metadata: () => new Promise(() => {}) }).ask(`tokens/${TOKEN}/instances/1`);
  assert.equal(silent.owner.hash, owner); assert.equal(silent.metadata, null);
  const full = await family({ record: cats, calls, metadata: async () => ({ metadata: { name: "Cat", external_url: "javascript:1" }, image_url: "ipfs://x", animation_url: null }) }).ask(`tokens/${TOKEN}/instances/1`);
  assert.equal(full.metadata.name, "Cat"); assert.equal(full.media_url, "ipfs://x"); assert.equal(full.external_app_url, null);
  await assert.rejects(family({ record: cats, calls }).ask(`tokens/${TOKEN}/instances/2`), status(404));
  await assert.rejects(family({ record: cats, calls }).ask(`tokens/${TOKEN}/instances/abc`), status(404));
  await assert.rejects(family({ record: cats, calls: () => new Error("fetch failed") }).ask(`tokens/${TOKEN}/instances/1`), /fetch failed/);
});

test("only an enumerable collection gives an inventory, newest first and paged", async () => {
  const record = token({ type: "ERC-721", decimals: null, total_supply: "70" });
  const calls = ({ data }) => data.startsWith("0x01ffc9a7") ? uint(1) : data.startsWith("0x4f6ccce7") ? uint(BigInt(`0x${data.slice(10)}`) + 1000n) : uint(0xb2);
  const { ask } = family({ record, calls });
  const first = await ask(`tokens/${TOKEN}/instances`);
  assert.equal(first.items.length, 50); assert.equal(first.items[0].id, "1069"); assert.deepEqual(first.next_page_params, { token_index: 20 });
  const second = await ask(`tokens/${TOKEN}/instances`, "token_index=20");
  assert.equal(second.items.length, 20); assert.equal(second.items.at(-1).id, "1000"); assert.equal(second.next_page_params, null);
  assert.equal(await family({ record }).ask(`tokens/${TOKEN}/instances`), undefined);
});

test("every list of recent events states the same span for the same node", async () => {
  const now = 1_700_000_000_000 + HEAD * 1000, hex = value => `0x${value.toString(16)}`;
  const one = (method, params = []) => {
    if (method === "eth_chainId") return hex(57073);
    if (method === "eth_syncing") return false;
    if (method === "eth_blockNumber") return hex(HEAD);
    if (method === "eth_getLogs") return [];
    if (method === "eth_getBlockByNumber") { const height = params[0] === "latest" ? HEAD : Number(params[0]); return { number: hex(height), hash: uint(height + 1), timestamp: hex(1_700_000_000 + height), transactions: [] }; }
    throw new Error(`Unexpected ${method}`);
  };
  const shared = { chainId: 57073, now: () => now, cached: (_key, _ttl, load) => load(), communityTags: { enrich: async value => value }, explorerApi: "https://index/api/v2",
    chain: { pruned: () => false, local: async (method, params) => one(method, params), batch: async calls => calls.map(([method, params]) => one(method, params)) },
    tokens: { floor: 10000, list: async () => [], get: async () => token(), current: async () => token() }, indexSource: { status: () => ({ mode: "instance" }), usable: () => false } };
  const ask = (create, suffix) => create(shared).answer({ suffix, params: new URLSearchParams() });
  const answers = await Promise.all([ask(createAddressesFamily, `addresses/${TOKEN}/token-transfers`), ask(createAddressesFamily, `addresses/${TOKEN}/logs`),
    ask(createTokensFamily, `tokens/${TOKEN}/transfers`), ask(createTransactionsFamily, "token-transfers")]);
  for (const { _ink_window: window } of answers) assert.deepEqual([window.from_block, window.to_block, window.blocks], [HEAD - 9899, HEAD, 9900]);
  assert.equal(new Set(answers.map(answer => answer._ink_window.from_timestamp)).size, 1);
});
