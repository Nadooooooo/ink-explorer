import assert from "node:assert/strict";
import { test } from "node:test";
import { Interface } from "ethers";
import { applyEtherPrice, createStatsFamily, shareEtherPrice, blockTime, feedPrice, gasPrices } from "../server/node/stats.mjs";
import { registerHooks } from "node:module";

registerHooks({ resolve(specifier, context, next) { try { return next(specifier, context); } catch (error) { if (specifier.startsWith(".") && context.parentURL?.includes("/src/") && !/\.[a-z]+$/.test(specifier)) return next(`${specifier}.ts`, context); throw error; } } });
const { normalizeGasOracle } = await import("../src/statistics-data.ts");

const NOW = Date.UTC(2026, 11, 23, 9), seconds = NOW / 1000;
const feed = new Interface(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function decimals() view returns (uint8)", "function description() view returns (string)"]);
const round = (answer, at) => [feed.encodeFunctionResult("latestRoundData", [1, answer, at, at, 1]), feed.encodeFunctionResult("decimals", [8]), feed.encodeFunctionResult("description", ["ETH / USD"])];
const history = { baseFeePerGas: ["0x64", "0x64", "0xc8"], reward: [["0x1", "0x2", "0x3"], ["0x0", "0x0", "0x0"], ["0x5", "0x6", "0x7"], ["0x3", "0x4", "0x5"]] };
const main = { total_addresses: { value: "14594228" }, total_transactions: { value: "425915996" }, yesterday_transactions: { value: "3169647" } };
const synced = { network: { online: true, synced: true }, head: 100, utilization: { percentage: 12.5 }, blocks: [100, 99, 98].map(height => ({ height, timestamp: new Date(height * 1000).toISOString() })) };

function stats({ state = synced, service = async () => main, batch, testnet = false } = {}) {
  const asked = [];
  const chain = { batch: async calls => { asked.push(calls.map(([method]) => method)); return batch ? batch(calls) : calls[0][0] === "eth_feeHistory" ? [history, "0x9"] : round(152020230000n, seconds - 200); } };
  const family = createStatsFamily({ testnet, chain, live: () => state, cached: (_key, _ttl, load) => load(), fetchJson: service, statsApi: "http://stats", now: () => NOW });
  return { family, asked, answer: query => family.answer({ suffix: "stats", params: new URLSearchParams(query) }) };
}

test("every source answers: the fields the pages read are there", async () => {
  const { family, answer } = stats(), value = await answer();
  assert.equal(family.policy, "node-first"); assert.ok(family.match("stats")); assert.ok(!family.match("stats/charts/transactions"));
  assert.equal(value.coin_price, "1520.20"); assert.equal(value.total_addresses, "14594228"); assert.equal(value.total_transactions, "425915996"); assert.equal(value.transactions_today, "3169647");
  assert.equal(value.total_blocks, "101"); assert.equal(value.average_block_time, 1000); assert.equal(value.network_utilization_percentage, 12.5); assert.equal(value._ink_source, "node");
  // The gas tracker reads the answer through this function: exact prices and tips; the short form has no tip.
  const detailed = await answer("gas_oracle=updated");
  assert.equal(value.gas_prices.average, 204 / 1e9); assert.equal(detailed.gas_prices.average.wei, "204"); assert.equal(detailed.gas_prices.average.priority_fee_wei, "4");
  for (const [oracle, tip] of [[normalizeGasOracle(value), null], [normalizeGasOracle(detailed), 4 / 1e9]]) {
    assert.deepEqual(oracle.estimates.average, { gwei: 204 / 1e9, tip }); assert.equal(oracle.updatedAt, new Date(NOW).toISOString());
  }
});

test("the stats service is asked without an old snapshot, and its failure leaves the rest", async () => {
  const seen = [];
  const { answer } = stats({ service: async (...args) => { seen.push(args); throw new Error("Upstream returned 502"); } }), value = await answer();
  assert.deepEqual(seen, [["http://stats/pages/main", 4000, false]]);
  assert.equal(value.total_addresses, null); assert.equal(value.total_transactions, null); assert.equal(value.coin_price, "1520.20"); assert.equal(value.total_blocks, "101");
});

test("malformed service values are unknown", async () => {
  const value = await stats({ service: async () => ({ total_addresses: { value: "many" }, total_transactions: null, yesterday_transactions: { value: -3 } }) }).answer();
  assert.deepEqual([value.total_addresses, value.total_transactions, value.transactions_today], [null, null, null]);
});

test("a node that fails or is still syncing states nothing", async () => {
  const down = await stats({ batch: () => { throw new Error("down"); }, state: { ...synced, network: { online: true, synced: false } } }).answer();
  for (const key of ["coin_price", "gas_prices", "gas_price_updated_at", "total_blocks", "average_block_time", "network_utilization_percentage"]) assert.equal(down[key], null, key);
  assert.equal(down.total_addresses, "14594228");
  const broken = await stats({ batch: calls => calls.map(() => new Error("bad")) }).answer();
  assert.equal(broken.coin_price, null); assert.equal(broken.gas_prices, null);
});

test("the test network has no price and does not ask for one", async () => {
  const { answer, asked } = stats({ testnet: true });
  assert.equal((await answer()).coin_price, null);
  assert.deepEqual(asked, [["eth_feeHistory", "eth_maxPriorityFeePerGas"]]);
});

test("a silent, future, negative or different feed gives no price", () => {
  assert.equal(feedPrice(round(100000000000n, seconds - 3600), NOW), "1000.00");
  assert.equal(feedPrice(round(100000000000n, seconds - 3601), NOW), null);
  assert.equal(feedPrice(round(100000000000n, seconds + 600), NOW), null);
  assert.equal(feedPrice(round(-1n, seconds), NOW), null); assert.equal(feedPrice(round(0n, seconds), NOW), null);
  const [data, decimals] = round(1n, seconds);
  assert.equal(feedPrice([data, decimals, feed.encodeFunctionResult("description", ["BTC / USD"])], NOW), null);
  assert.equal(feedPrice(["0x", "0x", "0x"], NOW), null);
});

test("gas prices are the next base fee plus the median tip; blocks where nobody paid one do not count", () => {
  const prices = gasPrices(history, "0x9");
  assert.deepEqual(["slow", "average", "fast"].map(speed => prices[speed].wei), ["203", "204", "205"]);
  assert.equal(gasPrices({ baseFeePerGas: ["0x64"], reward: [["0x0", "0x0", "0x0"]] }, "0x9").slow.wei, "109");
  assert.equal(gasPrices({ baseFeePerGas: ["0x64"], reward: [] }, null), null);
  assert.equal(gasPrices({ baseFeePerGas: [], reward: [] }, "0x9"), null); assert.equal(gasPrices(null, "0x9"), null);
});

test("the block time needs two dated blocks", () => {
  assert.equal(blockTime([]), null); assert.equal(blockTime(synced.blocks.slice(0, 1)), null);
  assert.equal(blockTime([{ height: 2, timestamp: "x" }, { height: 1, timestamp: "y" }]), null);
});

test("a late, failed or unknown ETH price leaves the answer of the index unchanged and on time", async () => {
  const answer = () => ({ coin_balance: "1", exchange_rate: "1526.12" });
  assert.equal((await shareEtherPrice(answer(), async () => "1500.05")).exchange_rate, "1500.05");
  for (const read of [async () => null, async () => { throw new Error("down"); }, () => { throw new Error("down"); }, () => new Promise(() => {})]) {
    const started = Date.now();
    assert.equal((await shareEtherPrice(answer(), read, 40)).exchange_rate, "1526.12");
    assert.ok(Date.now() - started < 1000);
  }
});

test("answers of the index take the ETH price of the header, for wrapped ETH and for balances only", () => {
  const weth = "0x4200000000000000000000000000000000000006";
  const value = applyEtherPrice({ items: [{ token: { address_hash: weth, exchange_rate: "1526.12" } }, { token: { address_hash: `0x${"1".repeat(40)}`, exchange_rate: "1.00" } }], profile: { coin_balance: "1", exchange_rate: "1526.12" } }, "1500.05");
  assert.deepEqual([value.items[0].token.exchange_rate, value.items[1].token.exchange_rate, value.profile.exchange_rate], ["1500.05", "1.00", "1500.05"]);
});
