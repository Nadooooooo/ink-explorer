// Chain statistics answered without the index. See families.mjs for the contract.
//
// Policy: node-first. The header of every page and the home page poll `stats`: it must never cost credits.
// The site reads coin_price (page header), total_addresses (home), gas_prices and gas_price_updated_at (gas
// tracker). Each source fails alone and leaves its own fields null:
//   our node        gas_prices, coin_price;
//   the live state  total_blocks, average_block_time, network_utilization_percentage;
//   stats service   total_addresses, total_transactions, transactions_today.
// Null, because no source we can defend states them: the coin's market cap, daily change and image, the
// gas used today, and the time a given gas price waits for inclusion.
// `gas_prices` are plain numbers in gwei, not rounded, as existing clients expect; `gas_oracle=updated` asks
// for the detailed objects with the exact wei.
import { Interface } from "ethers";
import { paddedQuantity, toHex, WETH } from "../chain-values.mjs";

const PRICE_FEED = "0xcc2cBeC935a472B01c9d791c22056C2D6E7E86ef";
// The feed wrote a new round at least every 27 minutes over the 150 rounds read on 2026-12-23. An hour of
// silence means it stopped (as Ink's first ETH/USD feed did in July): its last price is then not a current one.
const PRICE_MAX_AGE = 3600;
const feed = new Interface(["function latestRoundData() view returns (uint80,int256 answer,uint256,uint256 updatedAt,uint80)", "function decimals() view returns (uint8)", "function description() view returns (string)"]);

const SPEEDS = ["slow", "average", "fast"];
const GAS_WINDOW = 100, PERCENTILES = [35, 60, 90];
const gwei = wei => Number(wei) / 1e9;
const count = value => (typeof value === "string" || typeof value === "number") && /^\d{1,18}$/.test(String(value)) ? String(value) : null;

/** The ETH price of the Chainlink feed on Ink, as "1234.56", or null when the feed is silent or not the one expected. */
export function feedPrice([round, decimals, description], now = Date.now()) {
  try {
    if (feed.decodeFunctionResult("description", description)[0] !== "ETH / USD") return null;
    const { answer, updatedAt } = feed.decodeFunctionResult("latestRoundData", round);
    const age = now / 1000 - Number(updatedAt), price = Number(answer) / 10 ** Number(feed.decodeFunctionResult("decimals", decimals)[0]);
    return age <= PRICE_MAX_AGE && age > -60 && Number.isFinite(price) && price > 0 ? price.toFixed(2) : null;
  } catch { return null; }
}

/**
 * The ETH price every page shows: the header, wrapped ETH and balances in dollars read this one value.
 * One cached entry for all of them. The test network's coin has no price.
 */
export const createEtherPrice = ({ testnet, chain, cached, now = Date.now }) => signal => testnet ? Promise.resolve(null)
  : cached("node-stats:price", 30000, async () => {
    const calls = ["latestRoundData", "decimals", "description"].map(name => ["eth_call", [{ to: PRICE_FEED, data: feed.encodeFunctionData(name) }, "latest"]]);
    // A failure is kept like an answer: the feed is not asked again for every visitor.
    return chain.batch(calls, signal).then(answers => feedPrice(answers, now()), () => null);
  });

/**
 * Gives an answer of the index the ETH price of the site. The index has a price of its own: when ours is
 * late or unknown, its answer leaves unchanged and on time. Changes `value`.
 */
export async function shareEtherPrice(value, read, wait = 700) {
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, wait, null); });
  const price = await Promise.race([Promise.resolve().then(read).catch(() => null), late]);
  clearTimeout(timer);
  return price === null ? value : applyEtherPrice(value, price);
}

/** The index has its own price for ETH: its answers take the one the rest of the site shows. Changes `value`. */
export function applyEtherPrice(value, price) {
  let seen = 0;
  const visit = (item, depth) => {
    if (!item || typeof item !== "object" || depth > 8 || seen++ > 20000) return;
    const priced = !Array.isArray(item) && "exchange_rate" in item && ("coin_balance" in item || String(item.address_hash).toLowerCase() === WETH);
    if (priced) item.exchange_rate = price;
    for (const entry of Array.isArray(item) ? item : Object.values(item)) if (entry && typeof entry === "object") visit(entry, depth + 1);
  };
  visit(value, 0);
  return value;
}

/**
 * Prices paid lately: the base fee of the next block plus a tip. The tip is the median, over the last
 * blocks where somebody paid one, of the 35th, 60th and 90th percentile of the tips in the block.
 */
export function gasPrices(history, suggestedTip) {
  const base = paddedQuantity(history?.baseFeePerGas?.at?.(-1));
  if (base === null || !Array.isArray(history.reward)) return null;
  const tips = history.reward.map(row => Array.isArray(row) && row.length === SPEEDS.length ? row.map(paddedQuantity) : null)
    .filter(row => row && row.every(value => value !== null) && row.some(value => value > 0n));
  const suggested = paddedQuantity(suggestedTip);
  if (!tips.length && suggested === null) return null;
  return Object.fromEntries(SPEEDS.map((speed, index) => {
    const sorted = tips.map(row => row[index]).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    // Nobody paid a tip lately: the one our node suggests to wallets is the only known answer.
    const tip = sorted.length ? sorted[sorted.length >> 1] : suggested;
    return [speed, { base_fee: gwei(base), fiat_price: null, price: gwei(base + tip), priority_fee: gwei(tip), priority_fee_wei: String(tip), time: null, wei: String(base + tip) }];
  }));
}

/** Mean time between the blocks of the live window, in milliseconds. */
export function blockTime(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 2) return null;
  const span = Date.parse(blocks[0].timestamp) - Date.parse(blocks.at(-1).timestamp), steps = blocks[0].height - blocks.at(-1).height;
  return Number.isFinite(span) && span > 0 && steps > 0 ? Math.round(span / steps) : null;
}

export function createStatsFamily({ testnet, chain, live, cached, fetchJson, statsApi, now = Date.now }) {
  // A source that failed is not asked again for every visitor, and its absence is what gets cached: never an older value.
  const part = (key, ttl, loader) => cached(`node-stats:${key}`, ttl, () => loader().catch(() => null));

  const gas = signal => part("gas", 5000, async () => {
    const [history, tip] = await chain.batch([["eth_feeHistory", [toHex(GAS_WINDOW), "latest", PERCENTILES]], ["eth_maxPriorityFeePerGas"]], signal);
    const prices = gasPrices(history, tip);
    return prices && { prices, at: new Date(now()).toISOString() };
  });
  const price = createEtherPrice({ testnet, chain, cached, now });
  const totals = () => part("totals", 15000, () => fetchJson(`${statsApi}/pages/main`, 4000, false));

  async function answer({ params, signal }) {
    const detailed = params.get("gas_oracle") === "updated";
    const [gasNow, coinPrice, main] = await Promise.all([gas(signal), price(signal), totals()]);
    const state = live(), current = Boolean(state.network?.online && state.network.synced && Number.isSafeInteger(state.head));
    return {
      average_block_time: current ? blockTime(state.blocks) : null,
      coin_image: null, coin_price: coinPrice, coin_price_change_percentage: null,
      gas_price_updated_at: gasNow?.at ?? null, gas_prices: !gasNow || detailed ? gasNow?.prices ?? null : Object.fromEntries(SPEEDS.map(speed => [speed, gasNow.prices[speed].price])), gas_prices_update_in: null, gas_used_today: null,
      last_output_root_size: null, market_cap: null,
      network_utilization_percentage: current ? state.utilization?.percentage ?? null : null,
      secondary_coin_image: null, secondary_coin_price: null, static_gas_price: null,
      total_addresses: count(main?.total_addresses?.value),
      // Block 0 counts too.
      total_blocks: current ? String(state.head + 1) : null,
      total_transactions: count(main?.total_transactions?.value),
      // The index serves the last complete UTC day under this name; so does this.
      transactions_today: count(main?.yesterday_transactions?.value),
      tvl: null, _ink_source: "node",
    };
  }
  return { name: "stats", policy: "node-first", match: suffix => suffix === "stats", answer };
}
