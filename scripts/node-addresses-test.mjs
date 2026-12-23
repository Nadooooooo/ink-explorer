import assert from "node:assert/strict";
import { test } from "node:test";
import { id, AbiCoder, getAddress } from "ethers";
import { createAddressesFamily, readRecentLogs } from "../server/node/addresses.mjs";
import { codeTarget } from "../server/node/proxies.mjs";
import { LOG_WINDOW } from "../server/node/event-logs.mjs";
import { ChainReadError } from "../server/chain-reader.mjs";

const NOW = 1_800_000_000_000, HEAD = 50_000, CHAIN = 57073;
const hex = value => `0x${value.toString(16)}`, word = value => `0x${BigInt(value).toString(16).padStart(64, "0")}`;
const address = digit => `0x${String(digit).repeat(40)}`, me = address(1), other = address(2), target = address(3), asset = address(4);
const TRANSFER = id("Transfer(address,address,uint256)"), SINGLE = id("TransferSingle(address,address,address,uint256,uint256)"), BATCH = id("TransferBatch(address,address,address,uint256[],uint256[])");
const coder = AbiCoder.defaultAbiCoder();
const token = (address_hash, rest = {}) => ({ address_hash, name: "Token", symbol: "TOK", decimals: "18", type: "ERC-20", icon_url: null, exchange_rate: null, total_supply: "1", holders_count: null, circulating_market_cap: null, volume_24h: null, ...rest });
const log = (block, index, topics, data = word(5), from = asset) => ({ address: from, topics, data, blockNumber: hex(block), logIndex: hex(index), blockHash: word(block), transactionHash: word(block * 1000 + index), blockTimestamp: hex(NOW / 1000 - HEAD + block), transactionIndex: "0x0", removed: false });
const matches = (item, filter) => Number(item.blockNumber) >= Number(filter.fromBlock) && Number(item.blockNumber) <= Number(filter.toBlock) && (!filter.address || filter.address.toLowerCase() === item.address.toLowerCase()) &&
  (filter.topics || []).every((wanted, place) => wanted === null || (Array.isArray(wanted) ? wanted : [wanted]).some(topic => topic.toLowerCase() === item.topics[place]?.toLowerCase()));

/** A node with a few accounts; `override` answers first and may return an Error. */
function setup({ code = {}, slots = {}, nonce = "0x7", balances = {}, logs = [], list = [], get, override = () => undefined, tags } = {}) {
  const calls = [];
  const answer = ([method, params = []]) => {
    calls.push([method, params]);
    const special = override(method, params);
    if (special !== undefined) return special;
    if (method === "eth_chainId") return hex(CHAIN);
    if (method === "eth_syncing") return false;
    if (method === "eth_getBlockByNumber") { const number = params[0] === "latest" ? HEAD : Number(params[0]); return { number: hex(number), hash: word(number + 1), timestamp: hex(NOW / 1000 - HEAD + number) }; }
    if (method === "eth_getBalance") return "0x64";
    if (method === "eth_getTransactionCount") return nonce;
    if (method === "eth_getCode") return code[params[0].toLowerCase()] || "0x";
    if (method === "eth_getStorageAt") return slots[params[1]] || word(0);
    if (method === "eth_call") return params[0].data.startsWith("0x70a08231") && !params[0].data.endsWith(me.slice(2)) ? word(0) : balances[params[0].to.toLowerCase()] ?? word(0);
    if (method === "eth_getLogs") return logs.filter(item => matches(item, params[0]));
    throw new Error(`Unexpected ${method}`);
  };
  let batches = 0;
  const chain = { batch: async items => { batches++; return items.map(answer); }, local: async (...item) => answer(item), pruned: error => error.code === 4444 };
  const tokens = { list: async () => list, get: get || (async key => list.find(item => item.address_hash.toLowerCase() === key.toLowerCase()) || null) };
  const family = createAddressesFamily({ chainId: CHAIN, chain, tokens, now: () => NOW, cached: async (_key, _ttl, load) => load(), communityTags: { enrich: async profile => tags ? { ...profile, ...tags } : profile } });
  const ask = (path, query = "") => family.answer({ suffix: `addresses/${path}`, params: new URLSearchParams(query) });
  return { family, ask, calls, chain, batches: () => batches };
}

// Keys of the real index, read from Sepolia on 2026-12-23.
const PROFILE_KEYS = ["block_number_balance_updated_at", "coin_balance", "creation_status", "creation_transaction_hash", "creator_address_hash", "ens_domain_name", "exchange_rate", "has_beacon_chain_withdrawals", "has_logs", "has_token_transfers", "has_tokens", "has_validated_blocks", "hash", "implementations", "is_contract", "is_scam", "is_verified", "metadata", "name", "private_tags", "proxy_type", "public_tags", "reputation", "token", "watchlist_address_id", "watchlist_names"];
const PARTY_KEYS = ["ens_domain_name", "hash", "implementations", "is_contract", "is_scam", "is_verified", "metadata", "name", "private_tags", "proxy_type", "public_tags", "reputation", "watchlist_names"];
const TRANSFER_KEYS = ["block_hash", "block_number", "from", "log_index", "method", "timestamp", "to", "token", "token_type", "total", "transaction_hash", "type"];
const LOG_KEYS = ["address", "block_hash", "block_number", "block_timestamp", "data", "decoded", "index", "smart_contract", "topics", "transaction_hash"];
const has = (value, keys) => { for (const key of keys) assert(Object.hasOwn(value, key), `missing ${key}`); };

test("the family takes only the paths the chain can answer", () => {
  const { family } = setup();
  for (const path of ["", "/counters", "/token-balances", "/tokens", "/token-transfers", "/logs"]) assert(family.match(`addresses/${me}${path}`), path);
  for (const path of ["/transactions", "/internal-transactions", "/nft", "/coin-balance-history", "/coin-balance-history-by-day"]) assert(!family.match(`addresses/${me}${path}`), path);
  assert(!family.match("addresses"));
  assert(!family.match("addresses/0x12"));
});

test("an account without code: the index's keys, a verified balance, null for what only the index knows", async () => {
  const { ask } = setup();
  const profile = await ask(me);
  has(profile, PROFILE_KEYS);
  assert.equal(profile.hash, getAddress(me));
  assert.equal(profile.is_contract, false);
  assert.equal(profile.coin_balance, "100");
  assert.equal(profile.block_number_balance_updated_at, HEAD);
  assert.deepEqual([profile.balance_check.scope, profile.balance_check.source, profile.balance_check.block_hash], ["head", "local", word(HEAD + 1)]);
  assert.equal(profile.nonce, "7");
  assert.equal(profile._ink_source, "node");
  for (const key of ["creator_address_hash", "creation_transaction_hash", "is_verified", "is_scam", "has_logs", "name", "token"]) assert.equal(profile[key], null, key);
});

test("the nonce is never given as the index's transaction count", async () => {
  const counters = await setup().ask(`${me}/counters`);
  assert.deepEqual(counters, { transactions_count: null, token_transfers_count: null, gas_usage_count: null, validations_count: null, transactions_sent: "7", _ink_source: "node" });
  assert.equal((await setup({ code: { [me]: "0x6000" } }).ask(`${me}/counters`)).transactions_sent, null, "a contract sends no transaction");
  assert.equal((await setup({ code: { [me]: `0xef0100${"3".repeat(40)}` } }).ask(`${me}/counters`)).transactions_sent, "7", "a delegated account still does");
});

test("proxies: EIP-1967, its beacon, the older OpenZeppelin slot, EIP-1167 and EIP-7702", async () => {
  const slot = { eip1967: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc", eip1967_beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50", eip1967_oz: "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3" };
  for (const type of Object.keys(slot)) {
    const profile = await setup({ code: { [me]: "0x6000" }, slots: { [slot[type]]: word(type === "eip1967_beacon" ? other : target) }, balances: { [other]: word(target) } }).ask(me);
    assert.deepEqual([profile.proxy_type, profile.implementations], [type, [{ address_hash: getAddress(target), name: null }]]);
  }
  assert.deepEqual(codeTarget(`0x363d3d373d3d3d363d73${target.slice(2)}5af43d82803e903d91602b57fd5bf3`), { type: "eip1167", address: target });
  assert.deepEqual(codeTarget(`0xef0100${target.slice(2)}`), { type: "eip7702", address: target });
  assert.equal(codeTarget("0x6000"), null);
  // A slot used for something else does not name an address.
  assert.equal((await setup({ code: { [me]: "0x6000" }, slots: { [slot.eip1967]: `0x${"f".repeat(64)}` } }).ask(me)).proxy_type, null);
  // A slot the node could not read is not "no proxy", unless the code itself already names the target.
  const silent = method => method === "eth_getStorageAt" ? new Error("slow") : undefined;
  await assert.rejects(setup({ code: { [me]: "0x6000" }, override: silent }).ask(me), /unavailable/);
  assert.equal((await setup({ code: { [me]: `0xef0100${target.slice(2)}` }, override: silent }).ask(me)).proxy_type, "eip7702");
  assert.equal((await setup({ override: silent }).ask(me)).is_contract, false);
});

test("a token contract carries its token and name; an approved community name wins", async () => {
  const list = [token(asset, { name: "Known" }), token("0x4200000000000000000000000000000000000006", { exchange_rate: "2500" })];
  const profile = await setup({ code: { [asset]: "0x6000" }, list }).ask(asset);
  assert.deepEqual([profile.name, profile.token.name, profile.exchange_rate], ["Known", "Known", "2500"]);
  assert.equal((await setup({ code: { [asset]: "0x6000" }, list, tags: { name: "Tagged" } }).ask(asset)).name, "Tagged");
  assert.equal((await setup({ code: { [me]: "0x6000" }, get: async () => { throw new Error("down"); } }).ask(me)).token, null);
});

test("a node that is behind, on another chain or malformed gives no profile", async () => {
  const stale = (method, params) => method === "eth_getBlockByNumber" && params[0] === "latest" ? { number: hex(HEAD), hash: word(1), timestamp: hex(NOW / 1000 - 600) } : undefined;
  await assert.rejects(setup({ override: stale }).ask(me), /unavailable/);
  await assert.rejects(setup({ override: method => method === "eth_chainId" ? "0x1" : undefined }).ask(me), /unavailable/);
  for (const [name, value] of [["eth_getBalance", "100"], ["eth_getTransactionCount", null], ["eth_getCode", "nope"], ["eth_getBalance", new Error("x")]])
    await assert.rejects(setup({ override: method => method === name ? value : undefined }).ask(me), /unavailable/, name);
});

test("holdings: non-zero balances, a reverted balanceOf is counted, the most valuable first", async () => {
  const list = [token(address(5)), token(address(6), { exchange_rate: "2" }), token(address(7), { exchange_rate: "3" }), token(address(8)), token(address(9), { type: "ERC-1155" }), token(asset, { type: "ERC-721", decimals: null })];
  const balances = { [address(5)]: word(10n ** 20n), [address(6)]: word(10n ** 18n), [address(7)]: word(10n ** 18n), [address(8)]: new Error("execution reverted"), [asset]: word(2) };
  const { ask, calls } = setup({ list, balances });
  const page = await ask(`${me}/tokens`);
  assert.deepEqual(page.items.map(item => item.token.address_hash), [address(7), address(6), address(5), asset]);
  assert.deepEqual(page._ink_scope, { checked: 4, unread: 1, faked: 0, beyond: 0, block_number: HEAD });
  has(page.items[0], ["token", "token_id", "token_instance", "value"]);
  assert(calls.filter(([method]) => method === "eth_call").every(([, params]) => params[0].gas && params[1].blockHash), "bounded gas, one block");
  assert.deepEqual((await ask(`${me}/token-balances`)).map(item => item.value), page.items.map(item => item.value));
  assert.equal((await ask(`${me}/tokens`, "type=ERC-721")).items.length, 1);
});

test("a token that reports a balance for every address is left out and counted", async () => {
  const list = [token(address(5)), token(address(6))];
  const { ask } = setup({ list, override: (method, [call]) => method === "eth_call" && call.to === address(5) ? word(99) : undefined, balances: { [address(6)]: word(3) } });
  const page = await ask(`${me}/tokens`);
  assert.deepEqual(page.items.map(item => item.token.address_hash), [address(6)]);
  assert.equal(page._ink_scope.faked, 1);
});

test("holdings of a huge list stay bounded, are paged, and an unreadable list is not an empty one", async () => {
  const list = Array.from({ length: 1500 }, (_, index) => token(`0x${(index + 1).toString(16).padStart(40, "0")}`));
  const { ask, calls, batches, chain } = setup({ list, override: (method, [call]) => method === "eth_call" && call.data.endsWith(me.slice(2)) ? word(1) : undefined });
  const single = chain.batch;
  let running = 0, most = 0;
  chain.batch = async items => { most = Math.max(most, ++running); await new Promise(resolve => setImmediate(resolve)); try { return await single(items); } finally { running--; } };
  const first = await ask(`${me}/tokens`);
  assert.equal(calls.filter(([method]) => method === "eth_call").length, 2000, "each non-zero balance is checked once against an address nobody holds");
  assert(batches() <= 9);
  assert.equal(most, 2, "two batches at a time: quicker for the reader, still a small load for the node");
  assert.deepEqual([first.items.length, first.next_page_params, first._ink_scope.beyond], [50, { items_count: 50 }, 500]);
  const second = await ask(`${me}/tokens`, "items_count=50");
  assert.notEqual(second.items[0].token.address_hash, first.items[0].token.address_hash);
  assert.equal((await ask(`${me}/tokens`, "items_count=980")).next_page_params, null);
  assert.equal(await ask(`${me}/tokens`, "items_count=x"), undefined);
  await assert.rejects(setup({ list, override: method => method === "eth_call" ? "0x" : undefined }).ask(`${me}/tokens`), /unavailable/);
  assert.equal(await setup().ask(`${me}/tokens`), undefined, "no known token: only the index can answer");
  assert.equal(await setup().ask(`${me}/token-balances`), undefined);
});

test("transfers: every standard, newest first, once each, with the window they cover", async () => {
  const batchData = coder.encode(["uint256[]", "uint256[]"], [[1, 2], [10, 20]]);
  const logs = [
    log(HEAD, 0, [TRANSFER, word(me), word(other)], word(77)),
    log(HEAD, 1, [TRANSFER, word(me), word(me)], word(1)),
    log(HEAD - 5, 2, [TRANSFER, word(0), word(me), word(9)], "0x"),
    log(HEAD - 700, 3, [SINGLE, word(other), word(me), word(0)], coder.encode(["uint256", "uint256"], [4, 6])),
    log(HEAD - 9000, 4, [BATCH, word(other), word(other), word(me)], batchData),
    log(HEAD - 10, 5, [SINGLE, word(me), word(other), word(target)], coder.encode(["uint256", "uint256"], [4, 6])), // operator only
    log(HEAD - 11, 6, [TRANSFER, word(me), word(other)], "0x"), // shares the signature, states no amount
    log(HEAD - 12, 8, [TRANSFER, word(me), word(other)], `${word(1)}${"0".repeat(64)}`), // more data than the standard has
    log(HEAD - 13, 9, [TRANSFER, word(me), word(other), word(9)], word(1)), // the same, for a token id
    log(HEAD - 9901, 7, [TRANSFER, word(me), word(other)]),
  ];
  const { ask } = setup({ logs, code: { [other]: "0x6000" }, list: [token(asset, { decimals: "6" })] });
  const page = await ask(`${me}/token-transfers`);
  assert.deepEqual(page.items.map(item => [item.log_index, item.token_type, item.type]), [[1, "ERC-20", "token_transfer"], [0, "ERC-20", "token_transfer"], [2, "ERC-721", "token_minting"], [3, "ERC-1155", "token_burning"], [4, "ERC-1155", "token_transfer"], [4, "ERC-1155", "token_transfer"]]);
  page.items.forEach(item => { has(item, TRANSFER_KEYS); has(item.from, PARTY_KEYS); has(item.to, PARTY_KEYS); });
  assert.deepEqual(page.items[1].total, { decimals: "6", ui_multiplier: null, value: "77" });
  assert.equal(page.items[2].total.token_id, "9");
  assert.deepEqual(page.items.slice(4).map(item => [item.total.token_id, item.total.value]), [["1", "10"], ["2", "20"]]);
  assert.deepEqual([page.items[1].from.is_contract, page.items[1].to.is_contract], [false, true]);
  assert.equal(page.next_page_params, null);
  assert.deepEqual([page.items[0].timestamp, page._ink_window.to_timestamp, page._ink_window.from_timestamp], ["2027-01-15T08:00:00.000000Z", "2027-01-15T08:00:00.000000Z", "2027-01-15T05:15:01.000000Z"]);
  assert.deepEqual([page._ink_window.from_block, page._ink_window.to_block, page._ink_window.blocks], [HEAD - LOG_WINDOW + 1, HEAD, LOG_WINDOW]);
  assert.equal((await ask(`${me}/token-transfers`, "filter=to")).items.filter(item => item.to.hash !== getAddress(me)).length, 0);
  assert.equal((await ask(`${me}/token-transfers`, "type=ERC-721")).items.length, 1);
  assert.equal(await ask(`${me}/token-transfers`, "unknown=1"), undefined, "an unknown filter is not silently ignored");
});

test("a busy contract is paged from its last blocks without reading the whole window", async () => {
  const logs = Array.from({ length: 400 }, (_, index) => log(HEAD - Math.floor(index / 4), 3 - index % 4, [TRANSFER, word(other), word(target)], word(1), me));
  const { ask, calls } = setup({ logs });
  const seen = [];
  let query = "";
  for (let page = 0; page < 8; page++) {
    const answer = await ask(`${me}/logs`, query);
    answer.items.forEach(item => { has(item, LOG_KEYS); assert.equal(item.topics.length, 4); seen.push(`${item.block_number}:${item.index}`); });
    if (!answer.next_page_params) break;
    query = new URLSearchParams(answer.next_page_params).toString();
  }
  assert.equal(seen.length, 400);
  assert.equal(new Set(seen).size, 400);
  assert.equal(calls.filter(([method]) => method === "eth_getLogs")[0][1][0].fromBlock, hex(HEAD - 499));
  assert.equal(await ask(`${me}/logs`, "block_number=100&index=1"), undefined, "older than the window: only the index can continue");
  assert.equal(await ask(`${me}/logs`, "block_number=abc&index=1"), undefined);
});

test("pruned blocks shorten the window; an answer too large is asked again in smaller parts", async () => {
  const pruned = (method, [filter]) => method === "eth_getLogs" && Number(filter.fromBlock) < HEAD - 3000 ? new ChainReadError("pruned history unavailable", 4444) : undefined;
  const short = await setup({ override: pruned }).ask(`${me}/logs`);
  assert(short._ink_window.blocks > 1000 && short._ink_window.from_block >= HEAD - 3000);
  assert.equal(await setup({ override: method => method === "eth_getLogs" ? new ChainReadError("pruned history unavailable", 4444) : undefined }).ask(`${me}/logs`), undefined, "no log kept at all");
  const large = (method, [filter]) => method === "eth_getLogs" && Number(filter.toBlock) - Number(filter.fromBlock) > 100 ? new ChainReadError("query exceeds max results 20000") : undefined;
  const logs = Array.from({ length: 60 }, (_, index) => log(HEAD - index, 0, [TRANSFER, word(other), word(target)], word(1), me));
  assert.equal((await setup({ override: large, logs }).ask(`${me}/logs`)).items.length, 50);
  // The reader itself refuses an answer beyond its size: the whole request then fails, not one call of it.
  const heavy = setup({ logs }), single = heavy.chain.batch;
  heavy.chain.batch = async items => { if (items.some(([method, [filter] = []]) => method === "eth_getLogs" && Number(filter.toBlock) - Number(filter.fromBlock) > 100)) throw new ChainReadError("RPC answer too large"); return single(items); };
  assert.equal((await heavy.ask(`${me}/logs`)).items.length, 50);
  await assert.rejects(setup({ override: method => method === "eth_getLogs" ? new ChainReadError("query exceeds max results 20000") : undefined }).ask(`${me}/logs`));
});

test("malformed or misplaced logs are refused, never shown", async () => {
  const good = log(HEAD, 0, [TRANSFER, word(me), word(other)], word(1), me);
  for (const bad of [null, { ...good, address: "0x1" }, { ...good, topics: ["0x1"] }, { ...good, data: "zz" }, { ...good, removed: true }, { ...good, blockNumber: hex(1) }, { ...good, transactionHash: null }])
    await assert.rejects(setup({ override: method => method === "eth_getLogs" ? [bad] : undefined }).ask(`${me}/logs`), undefined, JSON.stringify(bad));
  await assert.rejects(setup({ override: method => method === "eth_getLogs" ? {} : undefined }).ask(`${me}/logs`), /unavailable/);
  const chain = setup({ override: method => method === "eth_getLogs" ? new Error("boom") : undefined }).chain;
  await assert.rejects(readRecentLogs(chain, { head: HEAD, filters: [{}] }), /boom/);
});

test("the events of an address are decoded as on the page of their transaction, and only the known ones", async () => {
  const weth = "0x4200000000000000000000000000000000000006", deposit = [id("Deposit(address,uint256)"), word(other)];
  const { items: [transfer, foreign] } = await setup({ logs: [log(HEAD, 1, [TRANSFER, word(me), word(other)], word(5), me), log(HEAD, 0, deposit, word(5), me)] }).ask(`${me}/logs`);
  assert.equal(transfer.decoded.method_call, "Transfer(address indexed from, address indexed to, uint256 value)");
  assert.equal(transfer.decoded.method_id, "ddf252ad");
  assert.deepEqual(transfer.decoded.parameters.map(item => item.value), [getAddress(me), getAddress(other), "5"]);
  assert.equal(transfer.decoded.abi.name, "Transfer");
  assert.equal(foreign.decoded, null, "a contract of its own may mean something else by the same name");
  const [wrapped] = (await setup({ logs: [log(HEAD, 0, deposit, word(5), weth)] }).ask(`${weth}/logs`)).items;
  assert.equal(wrapped.decoded.method_call, "Deposit(address indexed dst, uint256 wad)");
});

test("a contract Sourcify holds is verified; unknown, failing or slow leaves the answer open", async () => {
  const profile = async sourcify => {
    const calls = [];
    const answer = ([method, params = []]) => {
      calls.push(method);
      if (method === "eth_chainId") return hex(CHAIN);
      if (method === "eth_syncing") return false;
      if (method === "eth_getBlockByNumber") return { number: hex(HEAD), hash: word(HEAD + 1), timestamp: hex(NOW / 1000) };
      if (method === "eth_getBalance") return "0x64";
      if (method === "eth_getTransactionCount") return "0x1";
      if (method === "eth_getCode") return params[0].toLowerCase() === target ? "0x6001" : "0x";
      if (method === "eth_getStorageAt") return word(0);
      throw new Error(`Unexpected ${method}`);
    };
    const chain = { batch: async items => items.map(answer), local: async (...item) => answer(item), pruned: () => false };
    const family = createAddressesFamily({ chainId: CHAIN, chain, tokens: { list: async () => [], get: async () => null }, now: () => NOW, sourcify,
      cached: async (_key, _ttl, load) => load(), communityTags: { enrich: async value => value } });
    return family.answer({ suffix: `addresses/${target}`, params: new URLSearchParams() });
  };
  assert.equal((await profile({ summary: async () => ({ name: "Vault" }) })).is_verified, true);
  assert.equal((await profile({ summary: async () => null })).is_verified, null);
  assert.equal((await profile({ summary: async () => { throw new Error("down"); } })).is_verified, null);
  assert.equal((await profile(undefined)).is_verified, null);
  const started = Date.now();
  assert.equal((await profile({ summary: () => new Promise(resolve => setTimeout(resolve, 5000, { name: "late" }).unref()) })).is_verified, null);
  assert.ok(Date.now() - started < 3000, "a slow Sourcify does not hold the profile");
  // An account is never asked about: Sourcify only knows contracts.
  let asked = 0;
  const account = createAddressesFamily({ chainId: CHAIN, now: () => NOW, sourcify: { summary: async () => { asked++; return {}; } }, cached: async (_k, _t, load) => load(),
    communityTags: { enrich: async value => value }, tokens: { list: async () => [], get: async () => null },
    chain: { pruned: () => false, local: async () => { throw new Error("unexpected"); }, batch: async items => items.map(([method]) => method === "eth_chainId" ? hex(CHAIN) : method === "eth_syncing" ? false :
      method === "eth_getBlockByNumber" ? { number: hex(HEAD), hash: word(HEAD + 1), timestamp: hex(NOW / 1000) } : method === "eth_getBalance" ? "0x64" : method === "eth_getTransactionCount" ? "0x1" : method === "eth_getCode" ? "0x" : word(0)) } });
  assert.equal((await account.answer({ suffix: `addresses/${me}`, params: new URLSearchParams() })).is_verified, null);
  assert.equal(asked, 0);
});
