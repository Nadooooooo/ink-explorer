import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Interface } from "ethers";
import { LOG_WINDOW, TRANSFER } from "../server/node/event-logs.mjs";
import { createTokenUniverse, describeToken, readMarkets } from "../server/node/token-universe.mjs";

const CHAIN = 763373, address = digit => `0x${String(digit).repeat(40)}`;
const word = value => BigInt(value).toString(16).padStart(64, "0"), uint = value => `0x${word(value)}`;
const string = text => { const body = Buffer.from(text).toString("hex"); return `0x${word(32)}${word(body.length / 2)}${body.padEnd(Math.ceil(body.length / 64) * 64, "0")}`; };
const SELECTORS = { "0x06fdde03": "name", "0x95d89b41": "symbol", "0x313ce567": "decimals", "0x18160ddd": "supply", "0x70a08231": "balance" };
const erc20 = (name, symbol, supply = 1000n * 10n ** 18n) => ({ name: string(name), symbol: string(symbol), decimals: uint(18), supply: uint(supply), balance: uint(0) });
const erc721 = { name: string("Cats"), symbol: string("CAT"), supply: uint(3), erc721: uint(1), erc1155: uint(0), invalid: uint(0) };
const pool = (id, base, quote, extra = {}) => ({ pool_id: address(id), chain_id: String(CHAIN), base_token_address: base, quote_token_address: quote,
  base_token_icon_url: "https://img.example/base.png", quote_token_icon_url: "javascript:alert(1)", base_token_fully_diluted_valuation_usd: "2000", base_token_market_cap_usd: "1500",
  quote_token_fully_diluted_valuation_usd: "500", quote_token_market_cap_usd: null, liquidity: "50000", volume_usd_24h: "900", ...extra });

/** A node holding `contracts`, a pools service giving `pages`, both replaceable while the test runs. */
function world({ contracts = {}, pages = [{ items: [] }], logs = [], head = 20000, ...options } = {}) {
  const state = { contracts, pages, logs, head, clock: 1_000_000_000, calls: 0, batches: 0, ranges: [], requests: [] };
  const read = ({ to, data }) => {
    const field = data.startsWith("0x01ffc9a7") ? { "80ac58cd": "erc721", d9b67a26: "erc1155", ffffffff: "invalid" }[data.slice(10, 18)] : SELECTORS[data.slice(0, 10)];
    return state.contracts[to.toLowerCase()]?.[field] ?? new Error("execution reverted");
  };
  const chain = {
    batch: async calls => { state.batches++; state.calls += calls.length; if (state.down) throw new Error("node down"); return calls.map(([, [call]]) => read(call)); },
    local: async (method, params) => {
      if (state.down) throw new Error("node down");
      if (method === "eth_blockNumber") return `0x${state.head.toString(16)}`;
      if (method === "eth_getLogs") { const from = Number(params[0].fromBlock), to = Number(params[0].toBlock); state.ranges.push([from, to]); return state.logs.filter(log => Number(log.blockNumber) >= from && Number(log.blockNumber) <= to); }
      const value = read(params[0]); if (value instanceof Error) throw value; return value;
    },
  };
  const fetcher = async url => { state.requests.push(url); const page = state.pages[(state.requests.length - 1) % state.pages.length]; if (page instanceof Error) throw page; return new Response(typeof page === "string" ? page : JSON.stringify(page)); };
  const make = extra => createTokenUniverse({ chain, chainId: CHAIN, testnet: true, contractInfoApi: "https://pools.example", fetcher, now: () => state.clock, pause: async () => {}, background: false, log: () => {}, ...options, ...extra });
  return { state, chain, make, universe: make() };
}
const moved = (token, block) => ({ address: token, blockNumber: `0x${block.toString(16)}`, topics: [TRANSFER] });

test("pages of pools become named, priced tokens, most liquid first", async () => {
  const a = address(1), b = address(2), c = address(3);
  const { universe, state } = world({ contracts: { [a]: erc20("Alpha", "aLP"), [b]: erc20("Beta", "BET"), [c]: erc20("Gamma", "GAM") },
    pages: [{ items: [pool(7, a, b)], next_page_params: { page_token: "50000,0x7", page_size: 100 } }, { items: [pool(8, c, b, { liquidity: "90000" })], next_page_params: null }] });
  await universe.refresh();
  const list = await universe.list();
  assert.equal(state.requests.length, 2);
  assert.match(state.requests[1], /page_token=50000%2C0x7/);
  assert.equal(list[2].symbol, "aLP");
  assert.deepEqual(list.map(token => token.name), ["Beta", "Gamma", "Alpha"]);
  const alpha = list.find(token => token.name === "Alpha");
  assert.deepEqual(alpha, { address_hash: a, name: "Alpha", symbol: "aLP", decimals: "18", type: "ERC-20", icon_url: "https://img.example/base.png", exchange_rate: "2",
    total_supply: String(1000n * 10n ** 18n), holders_count: null, circulating_market_cap: "1500", volume_24h: "900" });
  const beta = list.find(token => token.name === "Beta");
  assert.equal(beta.volume_24h, "1800");
  assert.equal(beta.icon_url, null, "only https icons");
  assert.equal(beta.circulating_market_cap, null);
});

test("wrapped ether shows the ether price of the page header, and its cap follows", async () => {
  const weth = "0x4200000000000000000000000000000000000006", other = address(2);
  const { make } = world({ contracts: { [weth]: erc20("Wrapped Ether", "WETH"), [other]: erc20("Beta", "BET") }, pages: [{ items: [pool(7, weth, other)], next_page_params: null }] });
  let ether = "1500.05";
  const keys = [], priced = make({ testnet: false, cached: async key => { keys.push(key); return ether; } });
  await priced.refresh();
  const kept = await priced.list(), token = kept.find(item => item.symbol === "WETH");
  assert.strictEqual(await priced.list(), kept, "the same list while the ether price stands");
  assert.deepEqual([token.exchange_rate, Number(token.circulating_market_cap)], ["1500.05", 1500 * 1500.05 / 2]);
  assert.equal((await priced.get(weth)).exchange_rate, "1500.05"); assert.ok(keys.every(key => key === "node-stats:price"), "the header's own cached answer");
  ether = "1600";
  assert.equal((await priced.list()).find(item => item.symbol === "WETH").exchange_rate, "1600", "a new ether price rebuilds the kept list");
  const silent = make({ testnet: false, cached: async () => null });
  await silent.refresh();
  const quiet = await silent.get(weth);
  assert.deepEqual([quiet.exchange_rate, quiet.circulating_market_cap], [null, null], "a silent feed leaves no price, like the page header: never that of a pool");
});

test("a thin or untraded pool gives no price and no market cap", () => {
  const a = address(1), b = address(2);
  for (const extra of [{ liquidity: "9999" }, { volume_usd_24h: "0" }, { liquidity: null }]) {
    const market = readMarkets([pool(7, a, b, extra)], CHAIN).get(a);
    assert.equal(market.valuation, null); assert.equal(market.cap, null);
  }
  // The deepest pool decides, whatever a thin one claims.
  const market = readMarkets([pool(7, a, b, { liquidity: "500", base_token_fully_diluted_valuation_usd: "9e12" }), pool(8, a, b)], CHAIN).get(a);
  assert.equal(market.valuation, 2000);
});

test("malformed pool rows are skipped, native ether and other chains too", () => {
  const a = address(1), zero = address(0);
  const markets = readMarkets([null, 4, {}, { pool_id: 7 }, pool(7, "0x12", zero), pool(8, address(4), address(5), { chain_id: "1" }), pool(9, a, zero, { liquidity: "NaN", volume_usd_24h: "-3" }), pool(9, a, zero)], CHAIN);
  assert.deepEqual([...markets.keys()], [a]);
  assert.deepEqual(markets.get(a), { liquidity: 0, volume: null, icon: "https://img.example/base.png", valuation: null, cap: null });
});

test("a failing or emptied source keeps the list it gave before, and old prices expire", async () => {
  const a = address(1), { universe, state } = world({ contracts: { [address(1)]: erc20("Alpha", "ALP"), [address(2)]: erc20("Beta", "BET") }, pages: [{ items: [pool(7, address(1), address(2))] }] });
  await universe.refresh();
  for (const page of [new Error("offline"), "<html>", { items: [] }, { items: "no" }]) {
    state.pages = [page]; state.clock += 60000;
    await universe.refresh();
    assert.equal((await universe.list()).find(token => token.address_hash === a).exchange_rate, "2");
  }
  state.down = true; state.clock += 15 * 60000;
  await universe.refresh();
  const list = await universe.list();
  assert.equal(list.length, 2, "names stay");
  assert.ok(list.every(token => token.exchange_rate === null && token.volume_24h === null && token.circulating_market_cap === null));
});

test("the list is built once for all its readers, again when its data or the age of its prices changes, and nobody can edit it", async () => {
  const { universe, state } = world({ contracts: { [address(1)]: erc20("Alpha", "ALP"), [address(2)]: erc20("Beta", "BET") }, pages: [{ items: [pool(7, address(1), address(2))] }] });
  await universe.refresh();
  const list = await universe.list();
  assert.strictEqual(await universe.list(), list);
  assert.throws(() => { list[0].name = "Edited"; }, TypeError);
  assert.throws(() => list.push({}), TypeError);
  state.contracts[address(1)].supply = uint(500n * 10n ** 18n);
  await universe.refresh();
  assert.equal((await universe.list()).find(token => token.name === "Alpha").total_supply, String(500n * 10n ** 18n));
  // The service is silent: the prices leave the list although no refresh changed it.
  state.pages = [new Error("offline")]; state.clock += 15 * 60000;
  assert.equal((await universe.list()).find(token => token.name === "Alpha").exchange_rate, null);
});

test("nothing answers: an empty list, never an exception", async () => {
  const { universe, state } = world({ pages: [new Error("offline")] });
  state.down = true;
  assert.deepEqual(await universe.list(), []);
  await assert.rejects(universe.get(address(1)), /node down/);
});

test("contracts seen moving tokens join the list; later scans read only new blocks", async () => {
  const cats = address(4), junk = address(5), { universe, state } = world({ contracts: { [address(4)]: erc721 }, logs: [moved(address(4), 19990), moved(address(5), 19991), { address: "bad" }] });
  await universe.refresh();
  assert.deepEqual((await universe.list()).map(token => [token.address_hash, token.type, token.decimals, token.total_supply]), [[cats, "ERC-721", null, "3"]]);
  assert.equal(state.ranges[0][0], 20000 - LOG_WINDOW + 1);
  assert.ok(state.ranges.every(([from, to]) => to - from < 250));
  state.ranges = []; state.head += 10;
  await universe.refresh();
  assert.deepEqual(state.ranges, [[20001, 20010]]);
  assert.equal(await universe.get(junk), null);
});

test("the list survives a restart through its file, and a broken file is ignored", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "universe-"));
  try {
    const { universe, state, make } = world({ contracts: { [address(1)]: erc20("Alpha", "ALP"), [address(2)]: erc20("Beta", "BET") }, pages: [{ items: [pool(7, address(1), address(2))] }], dataDir });
    await universe.refresh();
    assert.deepEqual(await readdir(dataDir), [`token-universe-${CHAIN}.json`]);
    state.down = true; state.pages = [new Error("offline")];
    assert.equal((await make().list()).length, 2);
    await writeFile(path.join(dataDir, `token-universe-${CHAIN}.json`), "{broken");
    assert.deepEqual(await make().list(), []);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("one token is read from the chain when it is not listed; asks of the same moment share a batch", async () => {
  const { universe, state } = world({ contracts: { [address(6)]: { ...erc20("x", "x"), symbol: `0x${Buffer.from("MKR").toString("hex").padEnd(64, "0")}`, name: string("Bad\u202egnp\u0007") }, [address(7)]: erc721 } });
  const [token, cats, account, invalid] = await Promise.all([address(6), address(7), address(8), "0x12"].map(universe.get));
  assert.equal(state.batches, 1);
  assert.equal(token.symbol, "MKR", "bytes32 symbols");
  assert.equal(token.name, "Badgnp", "direction and control characters removed");
  assert.equal(token.exchange_rate, null);
  assert.equal(cats.type, "ERC-721");
  assert.equal(account, null); assert.equal(invalid, null);
  await universe.get(address(6));
  assert.equal(state.batches, 1, "remembered");
  state.contracts[address(6)].supply = uint(5);
  assert.equal((await universe.current(address(6))).total_supply, "5");
});

test("a contract is a token only on its own statements", () => {
  assert.equal(describeToken({ name: string("Pool manager") }), null);
  assert.equal(describeToken({ ...erc20("A", "A"), decimals: uint(256) }), null);
  assert.equal(describeToken({ ...erc20("A", "A"), balance: null }), null);
  assert.equal(describeToken({ ...erc721, erc721: uint(0), erc1155: uint(1), supply: null }).type, "ERC-1155");
  // Answers yes to every question: an honest ERC-165 contract denies 0xffffffff.
  assert.equal(describeToken({ erc721: uint(1), erc1155: uint(1), invalid: uint(1) }), null);
  // Traded tokens whose units also mint pictures stay divisible tokens.
  assert.equal(describeToken({ ...erc20("Beast", "BEAST"), erc721: uint(1), invalid: uint(0) }).type, "ERC-20");
});

test("wrapped ETH has the ETH price of the page header, never that of a pool", async () => {
  const weth = "0x4200000000000000000000000000000000000006", other = address(2);
  const abi = new Interface(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function decimals() view returns (uint8)", "function description() view returns (string)"]);
  let answer = 150005000000n;
  const { chain: node, make } = world({ testnet: false, contracts: { [weth]: erc20("Wrapped Ether", "WETH", 10n ** 18n), [other]: erc20("Other", "OTH") },
    pages: [{ items: [pool(7, weth, other, { base_token_fully_diluted_valuation_usd: "1526.12", base_token_market_cap_usd: "1526.12" })] }],
    cached: async (key, _ttl, load) => { assert.equal(key, "node-stats:price"); return load(); } });
  // The feed is one more contract behind the same node.
  const chain = { ...node, batch: async calls => {
    const name = ["latestRoundData", "decimals", "description"].find(item => calls[0][1][0].data === abi.getFunction(item).selector);
    if (!name || calls.length !== 3) return node.batch(calls);
    if (answer === null) throw new Error("feed down");
    return [abi.encodeFunctionResult("latestRoundData", [1, answer, 1_000_000, 1_000_000, 1]), abi.encodeFunctionResult("decimals", [8]), abi.encodeFunctionResult("description", ["ETH / USD"])];
  } };
  const priced = make({ chain });
  await priced.refresh();
  const find = async () => (await priced.list()).find(token => token.address_hash === weth);
  assert.equal((await find()).exchange_rate, "1500.05");
  assert.equal((await find()).circulating_market_cap, "1500.05");
  assert.equal((await priced.get(weth)).exchange_rate, "1500.05");
  assert.equal((await priced.get(other)).exchange_rate, "0.5", "other tokens keep the price of their pool");
  answer = null;
  assert.equal((await find()).exchange_rate, null, "no ETH price: no other price is put in its place");
});
