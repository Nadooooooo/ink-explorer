// The tokens this explorer knows without the index: the list other families read to name a token,
// price it, or find an address's holdings. See families.mjs for where it is created.
//
// Interface (kept stable; other families depend on it):
//   await universe.list()        -> Token[]   known tokens, most liquid first; never throws (may be []);
//                                the same frozen array until something in it changes: copy before editing
//   await universe.get(address)  -> Token | null   one token, read from the chain when not in the list
// Token is the index's token object: { address_hash, name, symbol, decimals (string), type
// ("ERC-20" | "ERC-721" | "ERC-1155"), icon_url, exchange_rate (string USD or null), total_supply
// (string or null), holders_count (null: only the index knows), circulating_market_cap (string or
// null), volume_24h (string or null) }.
// get() returns null when the chain says the address is not a token, and throws when our node does
// not answer: "not a token" would then be a guess.
//
// Added for the tokens family:
//   await universe.current(address)  like get(), with the total supply read now
//   universe.floor                   the liquidity under which a pool gives no price
//
// Where the list comes from:
//   - the pools service: which tokens trade on Ink, their icons, liquidity, volume and valuations;
//   - the address book of token-logos.mjs (mainnet);
//   - our node's recent logs: every contract that moved a token in the blocks it still keeps;
//   - the contracts themselves, for name, symbol, decimals, standard and supply. A pool names a
//     token only until its contract is read: the contract always wins.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { checksum } from "../canonical-feed.mjs";
import { decodeSymbol } from "../chain-facts.mjs";
import { createEtherPrice, WRAPPED_ETHER } from "./stats.mjs";
import knownLogos from "../known-logos.json" with { type: "json" };

const ADDRESS = /^0x[\da-f]{40}$/i, ZERO = `0x${"0".repeat(40)}`;
export const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const TRANSFER_SINGLE = "0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62";
export const TRANSFER_BATCH = "0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb";
/** Blocks of logs our node keeps for certain. */
export const LOG_WINDOW = 10000;

// A price needs a pool holding at least this many dollars, and at least MIN_TRADED traded in a day.
// On Ink (2026-12-23) some 120 of 260 traded tokens sit in launchpad pools of $5,000 to $9,000 that
// hold almost only the token itself: their "price" moves with one small purchase. Above $10,000 few
// of those remain, and the trade minimum removes the ones nobody trades (a pool filled once by its
// author states whatever price the author chose).
const LIQUIDITY_FLOOR = 10000, MIN_TRADED = 100;
const MARKET_LIFE = 15 * 60000;      // older market values are not shown: they would pass for current ones
const REFRESH_WANTED = 2 * 60000, REFRESH_IDLE = 10 * 60000;
const MAX_TOKENS = 1500, NEW_PER_REFRESH = 800, MAX_POOL_PAGES = 20, LOG_STEP = 250, CALLS = 200;
const MAX_POOL_BYTES = 4 * 1024 * 1024, FACTS_LIFE = 24 * 3600000;

const word = value => BigInt(value).toString(16).padStart(64, "0");
const READS = {
  name: "0x06fdde03", symbol: "0x95d89b41", decimals: "0x313ce567", supply: "0x18160ddd",
  balance: `0x70a08231${word(1)}`, erc721: `0x01ffc9a7${"80ac58cd".padEnd(64, "0")}`,
  erc1155: `0x01ffc9a7${"d9b67a26".padEnd(64, "0")}`, invalid: `0x01ffc9a7${"ffffffff".padEnd(64, "0")}`,
};
const integer = data => typeof data === "string" && /^0x[\da-f]{64}$/i.test(data) ? BigInt(data) : null;
const text = data => {
  const value = decodeSymbol(data);
  // Control and direction characters have no place in a name: they can rewrite the text around it.
  const clean = value?.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "").trim();
  return clean && clean.length <= 256 ? clean : null;
};
const amount = value => {
  if (typeof value !== "string" && typeof value !== "number" || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
};
const https = value => { try { return typeof value === "string" && value.length <= 2048 && new URL(value).protocol === "https:" ? value : null; } catch { return null; } };
/** A dollar value without exponent, to ten significant digits. */
function plain(value) {
  if (!(value > 0) || !Number.isFinite(value)) return null;
  const [digits, exponent] = value.toExponential(9).split("e"), shift = Number(exponent);
  const figures = digits.replace(".", "").replace(/0+$/, "");
  if (shift < 0) return `0.${"0".repeat(-shift - 1)}${figures}`;
  return figures.length <= shift + 1 ? figures.padEnd(shift + 1, "0") : `${figures.slice(0, shift + 1)}.${figures.slice(shift + 1)}`;
}

/** What the answers of one contract say it is, or null when it is no token. */
export function describeToken(answers) {
  const claims = data => integer(data) === 1n, honest = !claims(answers.invalid);
  const decimals = integer(answers.decimals), supply = integer(answers.supply);
  // Some traded tokens also claim ERC-721 (each unit mints a picture). Divisible units make them
  // ERC-20, as the index has them.
  const divisible = decimals > 0n && decimals <= 255n && supply !== null && integer(answers.balance) !== null;
  const type = divisible || !honest ? "ERC-20" : claims(answers.erc721) ? "ERC-721" : claims(answers.erc1155) ? "ERC-1155" : "ERC-20";
  if (type === "ERC-20" && (decimals === null || decimals > 255n || supply === null || integer(answers.balance) === null)) return null;
  return { name: text(answers.name), symbol: text(answers.symbol), decimals: type === "ERC-20" ? String(decimals) : null,
    type, supply: supply === null ? null : String(supply) };
}

/** Pool rows read into one market per token. Malformed rows are skipped. */
export function readMarkets(pools, chainId) {
  const markets = new Map(), seen = new Set();
  for (const pool of pools) {
    if (!pool || typeof pool !== "object" || typeof pool.pool_id !== "string" || seen.has(pool.pool_id.toLowerCase())) continue;
    if (pool.chain_id != null && String(pool.chain_id) !== String(chainId)) continue;
    seen.add(pool.pool_id.toLowerCase());
    const liquidity = amount(pool.liquidity) ?? 0, volume = amount(pool.volume_usd_24h);
    const sides = [...new Set(["base", "quote"].filter(side => ADDRESS.test(pool[`${side}_token_address`] ?? "")))];
    for (const side of sides) {
      const address = pool[`${side}_token_address`].toLowerCase();
      if (address === ZERO) continue;                         // native ether has no token contract
      const entry = markets.get(address) || { liquidity: -1, volume: null, icon: null, valuation: null, cap: null };
      if (volume !== null) entry.volume = (entry.volume ?? 0) + volume;
      entry.icon ||= https(pool[`${side}_token_icon_url`]);
      // The deepest pool speaks for the token: prices of thin pools drift apart from it.
      if (liquidity > entry.liquidity) {
        const priced = liquidity >= LIQUIDITY_FLOOR && volume >= MIN_TRADED;
        entry.liquidity = liquidity;
        entry.valuation = priced ? amount(pool[`${side}_token_fully_diluted_valuation_usd`]) : null;
        entry.cap = priced ? amount(pool[`${side}_token_market_cap_usd`]) : null;
      }
      markets.set(address, entry);
    }
  }
  return markets;
}

/**
 * @param {object} dependencies  see `nodeDependencies` in server.mjs; `fetcher`, `now` and `pause` are for tests
 */
export function createTokenUniverse({ chain, chainId, testnet = false, contractInfoApi, dataDir, withLogos = value => value, cached = (_key, _ttl, load) => load(),
  fetcher = fetch, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), background = true, log = console.warn }) {
  const file = dataDir ? path.join(dataDir, `token-universe-${chainId}.json`) : null;
  const book = testnet ? [] : Object.keys(knownLogos).filter(address => address !== ZERO);
  let tokens = new Map();                // address -> { facts, factsAt, supplyAt, score, seen }
  let markets = new Map(), marketsAt = 0, scanned = 0;
  let refreshing = null, refreshedAt = 0, first = null, restored = null;
  // The list built from the state above, for all the pages that read it. Whoever changes that state drops it.
  let built = null;
  const single = new Map(), waiting = new Map();
  let flushing = null, ready;
  const etherPrice = createEtherPrice({ testnet, chain, cached, now });
  const listed = new Promise(resolve => { ready = resolve; });

  // ---- reading contracts ----

  async function calls(requests, signal) {
    const answers = [];
    for (let index = 0; index < requests.length; index += CALLS)
      answers.push(...await chain.batch(requests.slice(index, index + CALLS).map(([to, data]) => ["eth_call", [{ to, data }, "latest"]]), signal));
    return answers.map(answer => answer instanceof Error ? null : answer);
  }
  async function readFacts(addresses, signal) {
    const fields = Object.keys(READS);
    const answers = await calls(addresses.flatMap(address => fields.map(field => [address, READS[field]])), signal);
    return new Map(addresses.map((address, row) => [address,
      describeToken(Object.fromEntries(fields.map((field, column) => [field, answers[row * fields.length + column]])))]));
  }

  // ---- the three sources ----

  async function readPools() {
    const rows = [], cursors = new Set();
    let query = "page_size=100";
    for (let page = 0; page < MAX_POOL_PAGES; page++) {
      const response = await fetcher(`${contractInfoApi}/pools?${query}`, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(12000) });
      if (!response.ok) { await response.body?.cancel(); throw new Error(`Pools service returned ${response.status}`); }
      const body = await response.text();
      if (body.length > MAX_POOL_BYTES) throw new Error("Pools answer too large");
      const value = JSON.parse(body);
      if (!Array.isArray(value?.items)) throw new Error("Malformed pools answer");
      rows.push(...value.items);
      const next = value.next_page_params;
      if (next == null) return rows;
      if (typeof next !== "object" || Object.values(next).some(field => !["string", "number"].includes(typeof field))) throw new Error("Malformed pools cursor");
      query = String(new URLSearchParams(Object.entries(next).map(([key, field]) => [key, String(field)])));
      if (cursors.has(query)) throw new Error("Pools cursor repeated");
      cursors.add(query);
    }
    return rows;                          // most liquid first: what lies beyond the limit has no price anyway
  }
  async function refreshMarkets() {
    const next = readMarkets(await readPools(), chainId);
    // The service has answered with an empty list during its own maintenance: keep what we had.
    if (!next.size && markets.size) throw new Error("Pools answer lost every token");
    markets = next; marketsAt = now(); built = null;
  }

  /** Counts, block by block, which contracts moved tokens. Each refresh reads only what is new. */
  async function scanLogs() {
    const head = Number(await chain.local("eth_blockNumber"));
    if (!Number.isSafeInteger(head)) throw new Error("Malformed head");
    let from = Math.max(0, head - LOG_WINDOW + 1, scanned + 1);
    while (from <= head) {
      const to = Math.min(head, from + LOG_STEP - 1);
      const logs = await chain.local("eth_getLogs", [{ fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics: [[TRANSFER, TRANSFER_SINGLE, TRANSFER_BATCH]] }]);
      if (!Array.isArray(logs)) throw new Error("Malformed logs");
      const counts = new Map();
      for (const entry of logs) if (ADDRESS.test(entry?.address ?? "")) counts.set(entry.address.toLowerCase(), (counts.get(entry.address.toLowerCase()) || 0) + 1);
      // Recent activity fades by half with every window, so that an old burst does not rank for ever.
      const fade = 0.5 ** ((to - from + 1) / LOG_WINDOW);
      for (const entry of tokens.values()) entry.score *= fade;
      for (const [address, count] of counts) {
        const entry = tokens.get(address);
        if (entry) { entry.score += count; entry.seen = now(); }
        else tokens.set(address, { facts: undefined, factsAt: 0, supplyAt: 0, score: count, seen: now() });
      }
      scanned = to; from = to + 1; built = null;
      if (from <= head) await pause(40);  // one large answer at a time: visitors share this process
    }
  }

  async function refreshFacts() {
    for (const address of [...markets.keys(), ...book]) if (!tokens.has(address)) tokens.set(address, { facts: undefined, factsAt: 0, supplyAt: 0, score: 0, seen: now() });
    const weight = address => (markets.get(address)?.liquidity ?? 0) * 1e6 + tokens.get(address).score;
    const due = [...tokens].filter(([, entry]) => now() - entry.factsAt > FACTS_LIFE).map(([address]) => address)
      .sort((a, b) => Number(!!tokens.get(a).facts) - Number(!!tokens.get(b).facts) || weight(b) - weight(a)).slice(0, NEW_PER_REFRESH);
    const facts = await readFacts(due);
    for (const [address, value] of facts) {
      const entry = tokens.get(address);
      entry.facts = value; entry.factsAt = entry.supplyAt = now();
    }
    built = null;
    // Supplies change; names do not. Prices are divided by them, so they are read with each refresh.
    const known = [...tokens].filter(([address, entry]) => entry.facts && !facts.has(address)).map(([address]) => address);
    const supplies = await calls(known.map(address => [address, READS.supply]));
    known.forEach((address, index) => {
      const supply = integer(supplies[index]);
      if (supply !== null) Object.assign(tokens.get(address), { facts: { ...tokens.get(address).facts, supply: String(supply) }, supplyAt: now() });
    });
    built = null;
    if (tokens.size > MAX_TOKENS) {
      const kept = new Set(book);
      const rank = ([address, entry]) => markets.has(address) || kept.has(address) ? Infinity : entry.facts === null ? -1 : entry.score;
      tokens = new Map([...tokens].sort((a, b) => { const x = rank(a), y = rank(b); return x === y ? 0 : y > x ? 1 : -1; }).slice(0, MAX_TOKENS));
      built = null;
    }
  }

  // ---- memory, disk and refresh ----

  async function restore() {
    if (!file) return;
    try {
      const saved = JSON.parse(await readFile(file, "utf8"));
      if (saved?.schema !== 1 || saved.chainId !== chainId || !Array.isArray(saved.tokens) || !Array.isArray(saved.markets)) return;
      for (const [address, entry] of saved.tokens) if (ADDRESS.test(address) && entry && typeof entry === "object" && Number.isFinite(entry.score))
        tokens.set(address, { facts: entry.facts ?? (entry.factsAt ? null : undefined), factsAt: Number(entry.factsAt) || 0, supplyAt: Number(entry.supplyAt) || 0, score: entry.score, seen: Number(entry.seen) || 0 });
      markets = new Map(saved.markets.filter(([address, entry]) => ADDRESS.test(address) && entry && typeof entry === "object"));
      marketsAt = Number(saved.marketsAt) || 0;
      scanned = Number.isSafeInteger(saved.scanned) ? saved.scanned : 0;
    } catch { /* first start, or an unreadable file: the sources rebuild it */ }
  }
  async function persist() {
    if (!file || !tokens.size) return;
    try {
      await mkdir(dataDir, { recursive: true });
      const draft = `${file}.${process.pid}`;
      await writeFile(draft, JSON.stringify({ schema: 1, chainId, savedAt: now(), scanned, marketsAt, tokens: [...tokens], markets: [...markets] }));
      await rename(draft, file);
    } catch (error) { log(`Token list not saved: ${error.message}`); }
  }
  const attempt = async (label, job) => { try { await job(); return true; } catch (error) { log(`Token list: ${label} not refreshed (${error.message})`); return false; } };

  /** One refresh at a time. Each source fails alone and leaves what it gave before. */
  function refresh() {
    refreshing ||= (async () => {
      restored ||= restore(); await restored;
      const priced = await attempt("pools", refreshMarkets);
      const read = await attempt("contracts", refreshFacts);
      if ([...tokens.values()].some(entry => entry.facts)) ready();   // the list is useful now; recent logs complete it
      if (await attempt("recent transfers", scanLogs)) await attempt("contracts", refreshFacts);
      if (priced || read) await persist();
    })().finally(() => { refreshing = null; refreshedAt = now(); ready(); });
    return refreshing;
  }
  /** The first list, or whatever is known after eight seconds. Later refreshes are never waited for. */
  async function known() {
    restored ||= restore(); await restored;
    if (!refreshing && now() - refreshedAt > REFRESH_WANTED) void refresh();
    if ([...tokens.values()].some(entry => entry.facts)) return;
    first ||= Promise.race([listed, pause(8000)]);
    await first;
  }
  if (background) {
    void refresh();
    setInterval(() => { if (now() - refreshedAt >= REFRESH_IDLE && !refreshing) void refresh(); }, 60000).unref();
  }

  // ---- the token object ----

  function token(address, facts, ether = null) {
    const market = now() - marketsAt < MARKET_LIFE ? markets.get(address) : undefined;
    // The service gives the value of the whole supply on Ink, not the price of one unit. The contract
    // gives that supply, read within the same refresh, so the division restores the pool's price.
    const supply = facts.supply && facts.decimals !== null ? Number(facts.supply) / 10 ** Number(facts.decimals) : 0;
    const traded = market?.valuation && supply > 0 ? market.valuation / supply : null;
    // One WETH is redeemed for one ETH by its contract: it has the price of ETH in the page header, not that
    // of a pool read minutes ago. When the feed is silent it has no price, like the header.
    const wrapped = !testnet && address === WRAPPED_ETHER, price = wrapped ? ether : traded && plain(traded);
    return withLogos({ address_hash: checksum(address), name: facts.name, symbol: facts.symbol, decimals: facts.decimals, type: facts.type,
      icon_url: market?.icon ?? markets.get(address)?.icon ?? null, exchange_rate: price, total_supply: facts.supply, holders_count: null,
      circulating_market_cap: price && traded && market.cap ? plain(wrapped ? market.cap / traded * Number(ether) : market.cap) : null,
      volume_24h: market?.volume > 0 ? plain(market.volume) : market?.volume === 0 ? "0" : null });
  }

  async function list() {
    try {
      const [, ether] = await Promise.all([known(), etherPrice()]);
      // Market values are left out once they are old, and wrapped ether follows the price of ether,
      // although nothing else changed.
      const current = now() - marketsAt < MARKET_LIFE;
      if (built?.current === current && built.ether === ether) return built.list;
      const list = [...tokens].filter(([, entry]) => entry.facts)
        .sort(([a, x], [b, y]) => (markets.get(b)?.liquidity ?? -1) - (markets.get(a)?.liquidity ?? -1) || y.score - x.score || (a < b ? -1 : 1))
        .map(([address, entry]) => Object.freeze(token(address, entry.facts, ether)));
      built = { current, ether, list: Object.freeze(list) };
      return built.list;
    } catch (error) { log(`Token list unavailable: ${error.message}`); return []; }
  }

  /** Unknown addresses asked in the same moment share one batch. */
  function factsOf(address) {
    const hit = single.get(address);
    if (hit && hit.until > now()) return hit.value;
    if (waiting.has(address)) return waiting.get(address).promise;
    const entry = {}; entry.promise = new Promise((resolve, reject) => Object.assign(entry, { resolve, reject }));
    waiting.set(address, entry);
    flushing ||= Promise.resolve().then(async () => {
      flushing = null;
      const group = [...waiting]; waiting.clear();
      try {
        const facts = await readFacts(group.map(([key]) => key));
        for (const [key, { resolve }] of group) {
          const value = facts.get(key);
          single.delete(key); single.set(key, { value, until: now() + (value ? 300000 : 60000) });
          if (single.size > 2000) single.delete(single.keys().next().value);
          resolve(value);
        }
      } catch (error) { for (const [, { reject }] of group) reject(error); }
    });
    return entry.promise;
  }
  async function get(address) {
    if (typeof address !== "string" || !ADDRESS.test(address)) return null;
    restored ||= restore(); await restored;
    const key = address.toLowerCase(), facts = tokens.get(key)?.facts ?? await factsOf(key);
    return facts ? token(key, facts, key === WRAPPED_ETHER ? await etherPrice() : null) : null;
  }
  async function current(address) {
    const value = await get(address);
    if (!value) return null;
    const supply = integer(await chain.local("eth_call", [{ to: address, data: READS.supply }, "latest"]).catch(error => { if (value.type === "ERC-20") throw error; return null; }));
    return { ...value, total_supply: supply === null ? null : String(supply) };
  }

  return { list, get, current, refresh, floor: LIQUIDITY_FLOOR };
}
