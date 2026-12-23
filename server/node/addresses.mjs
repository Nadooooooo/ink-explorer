// Addresses answered from the chain itself. See families.mjs for the contract.
//
// What the node states: balance, nonce, code, proxy target, the balances of the tokens this explorer
// knows, and the transfers and events of the last blocks it still keeps. What only an index knows
// (transactions received, creator, internal calls, NFTs by owner, balance history) is not matched here,
// so the page says that the index is closed instead of showing a partial list as if it were complete.
import { getAddress, id, Interface, zeroPadValue } from "ethers";
import { nodeReadiness } from "../node-readiness.mjs";
import { verifyAddressBalance } from "../address-balance.mjs";

const ADDRESS = /^0x[\da-f]{40}$/i, HASH = /^0x[\da-f]{64}$/i, WORD = HASH, DATA = /^0x(?:[\da-f]{2})*$/i;
const QUANTITY = /^0x[\da-f]{1,64}$/i;
const ZERO = `0x${"0".repeat(40)}`;
const WETH = "0x4200000000000000000000000000000000000006";
const PAGE = 50;
const hex = number => `0x${number.toString(16)}`;
const unavailable = () => new Error("Data source unavailable");

// Storage slots that name a proxy's target, in the order they are believed.
const SLOTS = {
  eip1967: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  eip1967_beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  // keccak256("org.zeppelinos.proxy.implementation"): older OpenZeppelin proxies, among them USDC.
  eip1967_oz: id("org.zeppelinos.proxy.implementation"),
};
const BEACON_IMPLEMENTATION = "0x5c60da1b", BALANCE_OF = "0x70a08231";

const slotAddress = value => typeof value === "string" && WORD.test(value) && /^0x0{24}/.test(value) && !/^0x0{64}$/.test(value) ? `0x${value.slice(26)}` : null;
/** The target written in the code itself: a minimal proxy (EIP-1167) or a delegated account (EIP-7702). */
export function codeTarget(code) {
  const clone = /^0x363d3d373d3d3d363d73([\da-f]{40})5af43d82803e903d91602b57fd5bf3/i.exec(code);
  if (clone) return { type: "eip1167", address: `0x${clone[1]}` };
  const delegate = /^0xef0100([\da-f]{40})$/i.exec(code);
  return delegate ? { type: "eip7702", address: `0x${delegate[1]}` } : null;
}

// The node keeps about 10,000 blocks of logs. Staying just inside keeps a list readable while it is paged.
export const LOG_WINDOW = 9900;
const FIRST_RANGE = 500, MAX_READS = 12;

/**
 * The newest logs our node still keeps, newest first, read backwards in growing ranges until `limit`
 * is passed or the window ends. A busy contract is thus answered from its last few hundred blocks.
 * Returns null when the node keeps no log at all.
 */
export async function readRecentLogs(chain, { head, filters, keep = () => true, limit = PAGE, before = null, window = LOG_WINDOW, signal }) {
  let floor = Math.max(0, head - window + 1), to = before ? Math.min(head, before.block) : head, size = FIRST_RANGE, reads = 0;
  const found = new Map();
  while (to >= floor && found.size <= limit) {
    if (reads++ >= MAX_READS) {
      if (!found.size) throw unavailable();
      break;
    }
    const from = Math.max(floor, to - size + 1);
    const answers = await chain.batch(filters.map(filter => ["eth_getLogs", [{ ...filter, fromBlock: hex(from), toBlock: hex(to) }]]), signal);
    const failed = answers.find(answer => answer instanceof Error);
    if (failed) {
      if (chain.pruned(failed)) { floor = from + Math.ceil((to - from + 1) / 2); continue; }
      // Too many logs for one answer: ask for fewer blocks.
      if (size > 1 && /exceed|too (?:large|many)|limit/i.test(failed.message)) { size = Math.max(1, Math.floor(Math.min(size, to - from + 1) / 4)); continue; }
      throw failed;
    }
    for (const log of answers.flatMap(answer => { if (!Array.isArray(answer)) throw unavailable(); return answer; })) {
      const row = readLog(log);
      if (row.block < from || row.block > to) throw unavailable();
      if ((!before || row.block < before.block || row.index < before.index) && keep(row)) found.set(`${row.block}:${row.index}`, row);
    }
    to = from - 1;
    size *= 4;
  }
  if (floor > head) return null;
  const rows = [...found.values()].sort((a, b) => b.block - a.block || b.index - a.index);
  const more = rows.length > limit || to >= floor;
  const logs = rows.slice(0, limit), last = logs.at(-1);
  return { logs, next: more && last ? { block_number: last.block, index: last.index } : null, from: floor, to: head };
}

function readLog(log) {
  const topics = log?.topics;
  if (!log || log.removed === true || !ADDRESS.test(log.address) || !Array.isArray(topics) || topics.length > 4 || topics.some(topic => !WORD.test(topic)) ||
      !DATA.test(log.data) || !HASH.test(log.blockHash) || !HASH.test(log.transactionHash) || !QUANTITY.test(log.blockNumber) || !QUANTITY.test(log.logIndex)) throw unavailable();
  const time = QUANTITY.test(log.blockTimestamp) ? Number(log.blockTimestamp) : null;
  return { address: getAddress(log.address), topics, data: log.data, block: Number(log.blockNumber), index: Number(log.logIndex), blockHash: log.blockHash, hash: log.transactionHash,
    timestamp: time === null ? null : new Date(time * 1000).toISOString() };
}

// Events whose parameter names the token standards themselves define, by signature and topic count.
const STANDARD_EVENTS = new Map([
  "Transfer(address indexed from, address indexed to, uint256 value)",
  "Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "Approval(address indexed owner, address indexed spender, uint256 value)",
  "Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)",
  "ApprovalForAll(address indexed owner, address indexed operator, bool approved)",
  "TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)",
  "TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)",
].map(text => {
  const abi = new Interface([`event ${text}`]), event = abi.fragments[0];
  return [`${event.topicHash}:${event.inputs.filter(input => input.indexed).length + 1}`, { abi, event, text }];
}));
export function decodeStandardEvent(topics, data) {
  const known = STANDARD_EVENTS.get(`${topics[0]?.toLowerCase()}:${topics.length}`);
  if (!known) return null;
  try {
    const values = known.abi.decodeEventLog(known.event, data, topics);
    const plain = value => Array.isArray(value) ? [...value].map(plain) : typeof value === "bigint" ? value.toString() : value;
    return { abi: null, method_call: known.text, method_id: topics[0].slice(2, 10).toLowerCase(),
      parameters: known.event.inputs.map((input, index) => ({ indexed: Boolean(input.indexed), name: input.name, type: input.type, value: plain(values[index]) })) };
  } catch { return null; }
}

const TRANSFER = id("Transfer(address,address,uint256)"), SINGLE = id("TransferSingle(address,address,address,uint256,uint256)"), BATCH = id("TransferBatch(address,address,address,uint256[],uint256[])");
/** The movement a transfer event states, or null for an event that only shares a signature. */
export function readTransfer(row) {
  const decoded = decodeStandardEvent(row.topics, row.data);
  if (!decoded || !/^Transfer/.test(decoded.method_call)) return null;
  const value = name => decoded.parameters.find(parameter => parameter.name === name)?.value;
  const movement = { from: value("from"), to: value("to") };
  if (value("ids")) return value("ids").length === value("values").length ? { ...movement, type: "ERC-1155", ids: value("ids"), values: value("values") } : null;
  if (value("id") !== undefined) return { ...movement, type: "ERC-1155", ids: [value("id")], values: [value("value")] };
  return value("tokenId") !== undefined ? { ...movement, type: "ERC-721", ids: [value("tokenId")], values: [null] } : { ...movement, type: "ERC-20", value: value("value") };
}

const cursorOf = params => {
  const block = params.get("block_number"), index = params.get("index");
  if (block === null && index === null) return null;
  return /^\d{1,12}$/.test(block || "") && /^\d{1,9}$/.test(index || "") ? { block: Number(block), index: Number(index) } : undefined;
};
const onlyKnown = (params, names) => [...params.keys()].every(name => names.includes(name));

export function createAddressesFamily({ chainId, chain, tokens, communityTags, cached, sourcify, now = Date.now }) {
  // A contract whose source Sourcify holds is verified. Unknown there is not "unverified" (another
  // service may hold it), and a slow answer must not hold the page: null in both cases.
  const sourceVerified = async address => {
    if (!sourcify) return null;
    let timer;
    try { return await Promise.race([sourcify.summary(address).then(found => found ? true : null), new Promise(resolve => { timer = setTimeout(resolve, 1500, null); })]); }
    catch { return null; }
    finally { clearTimeout(timer); }
  };
  const PATH = /^addresses\/(0x[\da-f]{40})(?:\/(counters|token-balances|tokens|token-transfers|logs))?$/i;
  const running = new Map(), codes = new Map();
  /** One read for the sections of a page that ask for the same facts at the same time. */
  const shared = (key, ttl, load) => {
    if (!running.has(key)) running.set(key, cached(`node-address:${key}`, ttl, load).finally(() => running.delete(key)));
    return running.get(key);
  };
  const known = () => tokens.list().catch(() => []);

  /** The head of a synced node. A node left behind must not present old state as current. */
  async function readHead() {
    const observedAt = now();
    const [chainName, sync, block] = await chain.batch([["eth_chainId"], ["eth_syncing"], ["eth_getBlockByNumber", ["latest", false]]]);
    if ([chainName, sync, block].some(value => value instanceof Error) || !HASH.test(block?.hash) || !nodeReadiness({ chain: chainName, expectedChainId: chainId, sync, block, now: observedAt }).synced) throw unavailable();
    return { number: Number(block.number), hash: block.hash.toLowerCase(), timestamp: Number(block.timestamp), observedAt: new Date(observedAt).toISOString() };
  }
  // Every value of one answer is read at the same block.
  const at = head => ({ blockHash: head.hash, requireCanonical: true });

  const facts = address => shared(`${address}:facts`, 5000, async () => {
    const head = await readHead(), where = at(head);
    const [balance, nonce, code, ...slots] = await chain.batch([["eth_getBalance", [address, where]], ["eth_getTransactionCount", [address, where]], ["eth_getCode", [address, where]],
      ...Object.values(SLOTS).map(slot => ["eth_getStorageAt", [address, slot, where]])]);
    if (!QUANTITY.test(balance) || !QUANTITY.test(nonce) || typeof code !== "string" || !DATA.test(code)) throw unavailable();
    const result = { head, balance: BigInt(balance).toString(), nonce: BigInt(nonce).toString(), size: code.length / 2 - 1, proxy: codeTarget(code) };
    if (result.size && !result.proxy) result.proxy = await slotTarget(slots, where);
    return result;
  });
  async function slotTarget(slots, where) {
    if (slots.some(slot => slot instanceof Error || !WORD.test(slot))) throw unavailable();
    const found = Object.keys(SLOTS).map((type, index) => ({ type, address: slotAddress(slots[index]) })).find(item => item.address);
    if (!found || found.type !== "eip1967_beacon") return found || null;
    const [answer] = await chain.batch([["eth_call", [{ to: found.address, data: BEACON_IMPLEMENTATION, gas: "0x7a120" }, where]]]);
    const address = slotAddress(answer);
    return address && { type: found.type, address };
  }

  async function profile(address) {
    const state = await facts(address), contract = state.size > 0;
    // An account that delegates its code (EIP-7702) stays an account: it is not a token.
    const asset = contract && state.proxy?.type !== "eip7702" ? await tokens.get(address).catch(() => null) : null;
    const token = asset?.address_hash?.toLowerCase() === address.toLowerCase() ? asset : null;
    const isVerified = contract && state.proxy?.type !== "eip7702" ? await sourceVerified(address) : null;
    // One WETH is one ETH by contract, and the token list gives it the ETH price of the page header.
    const price = (await known()).find(item => item.address_hash?.toLowerCase() === WETH)?.exchange_rate ?? null;
    const value = {
      hash: getAddress(address), is_contract: contract, name: token?.name ?? null, token,
      proxy_type: state.proxy?.type ?? null, implementations: state.proxy ? [{ address_hash: getAddress(state.proxy.address), name: null }] : [],
      coin_balance: null, block_number_balance_updated_at: null, exchange_rate: price,
      // Only the index knows the rest.
      creator_address_hash: null, creation_transaction_hash: null, creation_status: null, ens_domain_name: null, is_verified: isVerified, is_scam: null, reputation: null, metadata: null,
      has_beacon_chain_withdrawals: null, has_logs: null, has_token_transfers: null, has_tokens: null, has_validated_blocks: null,
      private_tags: [], public_tags: [], watchlist_address_id: null, watchlist_names: [],
      // Facts of the node that the index does not give.
      nonce: state.nonce, code_size: state.size, _ink_source: "node",
    };
    const { head } = state;
    const verified = await verifyAddressBalance(value, { chainId, currentBalance: async () => ({ balance: state.balance, block: head, source: "local", observedAt: head.observedAt }) });
    return communityTags.enrich(verified);
  }

  async function counters(address) {
    const state = await facts(address);
    return { transactions_count: null, token_transfers_count: null, gas_usage_count: null, validations_count: null,
      // The nonce counts what an account sent; a contract sends nothing, its nonce counts what it created.
      transactions_sent: state.size === 0 || state.proxy?.type === "eip7702" ? state.nonce : null, _ink_source: "node" };
  }

  const KNOWN_TOKENS = 1000, BALANCE_BATCH = 250, BATCHES_AT_ONCE = 2;
  // Some tokens report the same balance for every address, to look like a gift. Nobody has the key of
  // this address, so a token that gives it a balance says nothing about its holders.
  const NOBODY = BALANCE_OF + zeroPadValue(`0x${id("ink-explorer: an address nobody holds").slice(-40)}`, 32).slice(2);
  const genuine = new Map();
  async function leaveOutFakes(items, head) {
    const key = item => item.token.address_hash.toLowerCase();
    const unknown = items.filter(item => !(genuine.get(key(item))?.until > now()));
    for (let start = 0; start < unknown.length; start += BALANCE_BATCH) {
      const part = unknown.slice(start, start + BALANCE_BATCH);
      const answers = await chain.batch(part.map(item => ["eth_call", [{ to: item.token.address_hash, data: NOBODY, gas: "0x7a120" }, at(head)]]));
      if (genuine.size > 5000) genuine.clear();
      part.forEach((item, index) => { if (WORD.test(answers[index])) genuine.set(key(item), { value: BigInt(answers[index]) === 0n, until: now() + 3600000 }); });
    }
    return items.filter(item => genuine.get(key(item))?.value !== false);
  }
  /** Balances of the known tokens. Each call has its own gas, so that a hostile token only fails itself. */
  const holdings = address => shared(`${address}:holdings`, 10000, async () => {
    // An ERC-1155 contract only answers for one token number at a time.
    const all = (await known()).filter(token => ADDRESS.test(token?.address_hash) && token.type !== "ERC-1155");
    const list = all.slice(0, KNOWN_TOKENS);
    if (!list.length) return null;
    const head = await readHead(), data = BALANCE_OF + zeroPadValue(address, 32).slice(2), items = [];
    let unread = 0;
    const parts = Array.from({ length: Math.ceil(list.length / BALANCE_BATCH) }, (_, index) => list.slice(index * BALANCE_BATCH, (index + 1) * BALANCE_BATCH));
    const read = part => chain.batch(part.map(token => ["eth_call", [{ to: token.address_hash, data, gas: "0x7a120" }, at(head)]]));
    for (let start = 0; start < parts.length; start += BATCHES_AT_ONCE) {
      const group = parts.slice(start, start + BATCHES_AT_ONCE), answers = (await Promise.all(group.map(read))).flat();
      group.flat().forEach((token, index) => {
        const answer = answers[index];
        if (typeof answer !== "string" || !WORD.test(answer)) { unread++; return; }
        const value = BigInt(answer);
        if (value) items.push({ token, token_id: null, token_instance: null, value: value.toString(), _ink_source: "node" });
      });
    }
    if (unread === list.length) throw unavailable();
    const worth = item => {
      const price = item.token.exchange_rate == null ? NaN : Number(item.token.exchange_rate), decimals = item.token.decimals == null ? NaN : Number(item.token.decimals);
      const fiat = Number(item.value) / 10 ** decimals * price;
      return Number.isFinite(fiat) ? fiat : -1;
    };
    const held = await leaveOutFakes(items, head);
    const ranked = held.map(item => ({ item, fiat: worth(item) })).sort((a, b) => b.fiat - a.fiat).map(entry => entry.item);
    return { items: ranked, scope: { checked: list.length - unread, unread, faked: items.length - held.length, beyond: all.length - list.length, block_number: head.number } };
  });

  async function inventory(address, params) {
    if (!onlyKnown(params, ["type", "items_count", "fiat_value", "id", "value"])) return undefined;
    const held = await holdings(address);
    if (!held) return undefined;
    const types = params.get("type")?.split(","), items = types ? held.items.filter(item => types.includes(item.token.type)) : held.items;
    const count = params.get("items_count") ?? "0";
    if (!/^\d{1,6}$/.test(count)) return undefined;
    const start = Number(count), end = start + PAGE;
    return { items: items.slice(start, end), next_page_params: end < items.length ? { items_count: end } : null, _ink_source: "node", _ink_scope: held.scope };
  }

  /** Which addresses hold code. A failed read leaves the address unmarked. */
  async function withCode(addresses) {
    const unknown = [...new Set(addresses.map(address => address.toLowerCase()))].filter(address => !(codes.get(address)?.until > now()));
    if (codes.size > 5000) codes.clear();
    const answers = unknown.length ? await chain.batch(unknown.map(address => ["eth_getCode", [address, "latest"]])).catch(() => []) : [];
    unknown.forEach((address, index) => { if (DATA.test(answers[index])) codes.set(address, { value: answers[index].length > 2, until: now() + 600000 }); });
    return address => codes.get(address.toLowerCase())?.value ?? null;
  }
  const party = (address, contract, name = null) => ({ hash: getAddress(address), is_contract: contract, name, ens_domain_name: null, implementations: [], is_scam: null, is_verified: null,
    metadata: null, private_tags: [], proxy_type: null, public_tags: [], reputation: null, watchlist_names: [] });

  /** A page of recent logs with the window it covers; undefined when only the index can answer. */
  async function recent(params, filters, keep, render) {
    const before = cursorOf(params);
    if (before === undefined) return undefined;
    const head = await readHead(), found = await readRecentLogs(chain, { head: head.number, filters, keep, before });
    // A cursor older than the window was given by the index: only the index can continue from it.
    if (!found || before && before.block < found.from) return undefined;
    const [first] = await chain.batch([["eth_getBlockByNumber", [hex(found.from), false]]]);
    const since = QUANTITY.test(first?.timestamp) ? new Date(Number(first.timestamp) * 1000).toISOString() : null;
    return { items: await render(found.logs), next_page_params: found.next, _ink_source: "node",
      _ink_window: { from_block: found.from, to_block: found.to, blocks: found.to - found.from + 1, from_timestamp: since, to_timestamp: new Date(head.timestamp * 1000).toISOString() } };
  }

  async function logs(address, params) {
    if (!onlyKnown(params, ["block_number", "index", "items_count"])) return undefined;
    return recent(params, [{ address }], undefined, async rows => {
      if (!rows.length) return [];
      const name = (await known()).find(token => token.address_hash?.toLowerCase() === address.toLowerCase())?.name ?? null;
      const contract = (await withCode([address]))(address), emitter = party(address, contract, name);
      return rows.map(row => ({ address: emitter, smart_contract: emitter, block_hash: row.blockHash, block_number: row.block, block_timestamp: row.timestamp, data: row.data,
        decoded: decodeStandardEvent(row.topics, row.data), index: row.index, topics: [0, 1, 2, 3].map(position => row.topics[position] ?? null), transaction_hash: row.hash, _ink_source: "node" }));
    });
  }

  async function transfers(address, params) {
    const direction = params.get("filter"), types = params.get("type")?.split(","), token = params.get("token");
    if (!onlyKnown(params, ["block_number", "index", "filter", "type", "token", "items_count"]) || direction !== null && !["from", "to"].includes(direction) || token !== null && !ADDRESS.test(token)) return undefined;
    const me = zeroPadValue(address, 32), scope = token ? { address: token } : {};
    // The second topic is the sender of a Transfer and the operator of an ERC-1155 event, whose parties come one place later.
    const filters = [{ ...scope, topics: [TRANSFER, me] }, { ...scope, topics: [[TRANSFER, SINGLE, BATCH], null, me] }, { ...scope, topics: [[SINGLE, BATCH], null, null, me] }];
    const side = value => value.toLowerCase() === address.toLowerCase();
    return recent(params, filters, row => {
      const movement = readTransfer(row);
      return Boolean(movement) && (direction ? side(movement[direction]) : side(movement.from) || side(movement.to)) && (!types || types.includes(movement.type));
    }, async rows => {
      const assets = new Map((await known()).map(item => [item.address_hash?.toLowerCase(), item]));
      const missing = [...new Set(rows.map(row => row.address.toLowerCase()))].filter(key => !assets.has(key));
      (await Promise.all(missing.map(key => tokens.get(key).catch(() => null)))).forEach((item, index) => { if (item) assets.set(missing[index], item); });
      const movements = rows.map(row => ({ row, move: readTransfer(row) }));
      const contract = await withCode(movements.flatMap(({ move }) => [move.from, move.to]));
      const entity = value => party(value, contract(value), assets.get(value.toLowerCase())?.name ?? null);
      return movements.flatMap(({ row, move }) => {
        const asset = { ...(assets.get(row.address.toLowerCase()) || { address_hash: row.address, name: null, symbol: null, decimals: null, icon_url: null, exchange_rate: null, total_supply: null, holders_count: null, circulating_market_cap: null, volume_24h: null }), type: move.type };
        const base = { block_hash: row.blockHash, block_number: row.block, from: entity(move.from), to: entity(move.to), log_index: row.index, method: null, timestamp: row.timestamp, token: asset, token_type: move.type,
          transaction_hash: row.hash, type: move.from === ZERO ? "token_minting" : move.to === ZERO ? "token_burning" : "token_transfer", _ink_source: "node" };
        if (move.type === "ERC-20") return [{ ...base, total: { decimals: asset.decimals, ui_multiplier: null, value: move.value } }];
        // A very long batch stays one row, which the page unfolds; the index gives one row per token.
        if (move.ids.length > PAGE) return [{ ...base, total: { decimals: null, token_ids: move.ids, values: move.values } }];
        return move.ids.map((token_id, index) => ({ ...base, total: { token_id, token_instance: null, ...(move.type === "ERC-1155" ? { decimals: null, value: move.values[index] } : {}) } }));
      });
    });
  }

  return {
    name: "addresses", policy: "index-first", match: suffix => PATH.test(suffix),
    // Our node knows a recent window and the known tokens only: the index, when it answers, knows all.
    partial: suffix => /\/(?:token-transfers|logs|tokens|token-balances)$/.test(suffix),
    async answer({ suffix, params }) {
      const [, given, section] = PATH.exec(suffix), address = given.toLowerCase();
      if (!section) return profile(address);
      if (section === "counters") return counters(address);
      if (section === "token-balances") return (await holdings(address))?.items;
      if (section === "tokens") return inventory(address, params);
      const read = section === "logs" ? logs : transfers;
      return shared(`${address}:${section}?${params}`, 5000, () => read(address, params));
    },
    /** The known fungible tokens, for modules outside the families (approvals). */
    knownTokens: async () => (await known()).filter(token => token.type === "ERC-20" && ADDRESS.test(token.address_hash)),
  };
}
