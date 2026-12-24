import assert from "node:assert/strict";
import { test } from "node:test";
import { id as topicId } from "ethers";
import { createChainReader } from "../server/chain-reader.mjs";
import { createTransactionsFamily } from "../server/node/transactions.mjs";
import { decodeEvent, logTransfers, transferStandard } from "../server/node/event-logs.mjs";
import { queryTransactions } from "../server/transaction-query.mjs";

const hex = value => `0x${value.toString(16)}`, word = value => BigInt(value).toString(16).padStart(64, "0");
const blockHash = (n, branch = 0) => `0x${word(n * 10 + 1 + branch)}`, txHash = (n, p) => `0x${word(1e9 + n * 100 + p)}`;
const account = n => `0x${n.toString(16).padStart(40, "0")}`, topic = address => `0x${"0".repeat(24)}${address.slice(2)}`;
const TOKEN = account(0xaaa), OTHER = account(0xbbb), ALICE = account(0xa11ce), BOB = account(0xb0b), ZERO = account(0);
const TRANSFER = topicId("Transfer(address,address,uint256)"), BATCH = topicId("TransferBatch(address,address,address,uint256[],uint256[])");
const WETH = "0x4200000000000000000000000000000000000006";
const T0 = 1_700_000_000, HEAD = 200;
const erc20 = (value = 5n) => ({ address: TOKEN, topics: [TRANSFER, topic(ALICE), topic(BOB)], data: `0x${word(value)}` });
const batch = (ids, values) => ({ address: OTHER, topics: [BATCH, topic(ALICE), topic(ZERO), topic(BOB)],
  data: `0x${[64, 64 + 32 * (ids.length + 1), ids.length, ...ids, values.length, ...values].map(word).join("")}` });

/** Three transactions a block: the deposit, a token call, and a value transfer that fails in every tenth block. */
function world({ retained = 1000, history = "ok", special = {}, tamper, stale = false } = {}) {
  const now = () => (T0 + HEAD + (stale ? 1000 : 1)) * 1000, calls = [];
  const txs = n => Array.from({ length: 3 }, (_, p) => ({ hash: txHash(n, p), blockHash: blockHash(n), blockNumber: hex(n), transactionIndex: hex(p), from: p ? ALICE : "0xdeaddeaddeaddeaddeaddeaddeaddeaddead0001",
    to: p === 0 ? "0x4200000000000000000000000000000000000015" : p === 1 ? TOKEN : BOB, value: p === 2 ? "0x64" : "0x0", gas: "0x5208", input: p === 0 ? "0x3db6be2b00" : p === 1 ? `0xa9059cbb${word(BOB)}${word(5)}` : "0x",
    type: p ? "0x2" : "0x7e", ...(p ? { nonce: hex(n), maxFeePerGas: "0x14", maxPriorityFeePerGas: "0x2" } : {}), ...special[`${n}:${p}`]?.tx }));
  const block = (n, full) => n > HEAD || n < 0 ? null : { number: hex(n), hash: blockHash(n), parentHash: blockHash(n - 1), timestamp: hex(T0 + n), baseFeePerGas: "0x7", transactions: full ? txs(n) : txs(n).map(tx => tx.hash) };
  const receipts = n => txs(n).map((tx, p) => ({ transactionHash: tx.hash, blockHash: blockHash(n), blockNumber: hex(n), transactionIndex: hex(p), from: tx.from, to: tx.to, type: tx.type, contractAddress: null,
    gasUsed: "0x5208", effectiveGasPrice: p ? "0xa" : "0x0", l1Fee: p ? "0x3" : "0x0", l1GasUsed: "0x640", l1GasPrice: "0x9", daFootprintGasScalar: "0x190", ...(p ? {} : { depositNonce: hex(n + 7) }),
    status: p === 2 && n % 10 === 0 ? "0x0" : "0x1", logsBloom: "0x00", logs: (special[`${n}:${p}`]?.logs || (p === 1 ? [erc20()] : [])).map((log, i) => ({ ...log, logIndex: hex(p * 1000 + i), blockHash: blockHash(n), blockNumber: hex(n), transactionHash: tx.hash })), ...special[`${n}:${p}`]?.receipt }));
  const place = hash => { const value = Number(BigInt(hash)) - 1e9; return [Math.floor(value / 100), value % 100]; };
  const pruned = () => Object.assign(new Error("pruned history unavailable"), { code: 4444 });
  const answer = (method, params, old) => {
    const at = params[0] === "latest" ? HEAD : Number(params[0]);
    if (method === "eth_chainId") return hex(57073);
    if (method === "eth_syncing") return false;
    if (method === "eth_getBlockByNumber") return block(at, params[1]);
    if (method === "eth_getTransactionByHash") { const [n, p] = place(params[0]); return n >= 1 && n <= HEAD && p < 3 ? txs(n)[p] : special.unknown?.[params[0]] ?? null; }
    if (method === "eth_getTransactionReceipt") { const [n, p] = place(params[0]); return old || n > HEAD - retained ? receipts(n)[p] : null; }
    if (method === "eth_getBlockReceipts") return old || at > HEAD - retained ? receipts(at) : null;
    if (method === "eth_getCode") return [TOKEN, OTHER].includes(params[0]) || params[0].startsWith("0x42") ? "0x6001" : "0x";
    if (method === "eth_call") return params[0].data === "0x313ce567" ? `0x${word(6)}` : `0x${word(32)}${word(3)}${Buffer.from(params[0].data === "0x95d89b41" ? "TKN" : "Tok").toString("hex").padEnd(64, "0")}`;
    if (method === "eth_getLogs") {
      const from = Number(params[0].fromBlock), to = Number(params[0].toBlock);
      if (from <= HEAD - retained) return pruned();
      return Array.from({ length: to - from + 1 }, (_, i) => receipts(from + i)).flat().flatMap(receipt => receipt.logs).filter(log => params[0].topics[0].includes(log.topics[0]));
    }
    throw new Error(`unexpected ${method}`);
  };
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body), old = url !== "http://local", list = Array.isArray(body) ? body : [body];
    calls.push(...list.map(item => ({ old, method: item.method, params: item.params })));
    if (old && history === "down") return new Response("x", { status: 503 });
    const answers = list.map(item => {
      let result = answer(item.method, item.params, old);
      result = tamper ? tamper({ old, method: item.method, params: item.params, result, count: calls.filter(call => call.method === item.method).length }) : result;
      return result instanceof Error ? { jsonrpc: "2.0", id: item.id, error: { code: result.code, message: result.message } } : { jsonrpc: "2.0", id: item.id, result };
    });
    return new Response(JSON.stringify(Array.isArray(body) ? answers : answers[0]), { status: 200 });
  };
  const chain = createChainReader({ localUrl: "http://local", historyUrls: ["http://history"], fetcher, now });
  const universe = { list: async () => [{ address_hash: TOKEN, name: "Known", symbol: "KNW", decimals: "18", type: "ERC-20" }], get: async address => address === TOKEN ? { address_hash: TOKEN, name: "Known", symbol: "KNW", decimals: "18", type: "ERC-20" } : null };
  const family = createTransactionsFamily({ chain, chainId: 57073, tokens: universe, communityTags: { enrich: async profile => profile.hash === "0x0000000000000000000000000000000000000B0b" ? { ...profile, name: "Bob" } : profile }, now });
  const ask = (path, params = "") => family.answer({ suffix: path, params: new URLSearchParams(params) });
  return { family, ask, calls, now };
}
const walkPages = async (ask, path, base = "") => {
  const pages = []; let query = base;
  for (let i = 0; i < 60; i++) { const page = await ask(path, query); pages.push(page); if (!page.next_page_params) return pages; query = `${base}&${new URLSearchParams(page.next_page_params)}`; }
  throw new Error("endless paging");
};

test("the list pages to the first block without a gap or a repeat", async () => {
  const { ask } = world(), pages = await walkPages(ask, "transactions"), rows = pages.flatMap(page => page.items);
  assert.equal(pages[0].items.length, 50);
  assert.deepEqual(pages[0].next_page_params, { block_number: 184, index: 1 });
  assert.equal(rows.length, 201 * 3);
  assert.equal(new Set(rows.map(row => row.hash)).size, rows.length);
  assert.ok(rows.every((row, i) => !i || row.block_number < rows[i - 1].block_number || row.block_number === rows[i - 1].block_number && row.position < rows[i - 1].position));
  assert.ok(rows.every(row => row._ink_source === "node" && ["ok", "error"].includes(row.status)));
  assert.equal(rows[0].timestamp, "2023-11-14T22:16:40.000000Z", "the time format of the index");
});

test("a filter is honoured exactly or the request is declined", async () => {
  const { ask } = world();
  for (const query of ["type=token_transfer", "filter=pending", "method=transfer", "foo=1", "block_number=5", "block_number=x&index=1"]) assert.equal(await ask("transactions", query), undefined, query);
  const values = (await walkPages(ask, "transactions", "type=coin_transfer")).flatMap(page => page.items);
  assert.equal(values.length, 201); assert.ok(values.every(row => row.value === "100"));
  assert.equal((await walkPages(ask, "transactions", "method=0xa9059cbb")).flatMap(page => page.items).length, 201);
});

test("names come from the token list, the labels and the protocol; a bare selector is not a name", async () => {
  const { ask } = world({ special: { "200:2": { tx: { input: "0x12345678" } } } }), [bob, token, deposit] = (await ask("transactions")).items;
  assert.equal(bob.to.name, "Bob"); assert.equal(bob.to.is_contract, false); assert.equal(bob.method, "0x12345678");
  assert.equal(token.to.name, "Known"); assert.equal(token.method, "transfer"); assert.deepEqual(token.transaction_types, ["contract_call", "token_transfer"]);
  assert.equal(deposit.method, "setL1BlockValuesJovian"); assert.equal(deposit.to.name, "L1Block"); assert.equal(deposit.nonce, 207); assert.equal(deposit.fee.value, "0"); assert.equal(deposit.priority_fee, null);
});

test("a transaction states its result and every part of its fee", async () => {
  const { ask, calls } = world(), row = await ask(`transactions/${txHash(190, 2)}`);
  assert.equal(row.status, "error"); assert.equal(row.nonce, 190); assert.equal(row.type, 2); assert.equal(row.fee.value, String(21000 * 10 + 3)); assert.equal(row.l1_fee, "3");
  assert.equal(row.transaction_burnt_fee, String(21000 * 7)); assert.equal(row.priority_fee, String(21000 * 3)); assert.equal(row.is_pending_update, false);
  for (const key of ["decoded_input", "revert_reason", "token_transfers", "has_error_in_internal_transactions", "exchange_rate"]) assert.equal(row[key], null, key);
  assert.equal(calls.some(call => call.old), false);
});

test("a pruned receipt comes from history, once", async () => {
  const { ask, calls } = world({ retained: 10 }), path = `transactions/${txHash(20, 1)}`;
  assert.equal((await ask(path)).status, "ok"); assert.equal((await ask(`${path}/logs`)).items.length, 1); assert.equal((await ask(`${path}/token-transfers`)).items.length, 1);
  assert.equal(calls.filter(call => call.old).length, 1);
});

test("with history down the body is shown, the result is unknown, and the tabs do not say none", async () => {
  const { ask } = world({ retained: 10, history: "down" }), path = `transactions/${txHash(20, 2)}`, row = await ask(path);
  assert.equal(row.value, "100"); assert.equal(row.block_number, 20); assert.equal(row._ink_receipt, "unavailable"); assert.equal(row.is_pending_update, true);
  for (const key of ["status", "fee", "gas_used", "gas_price", "l1_fee"]) assert.equal(row[key], null, key);
  for (const tab of ["logs", "token-transfers"]) await assert.rejects(ask(`${path}/${tab}`), /oldResultsUnavailable/);
  const page = await ask("transactions", "block_number=20&index=3");
  assert.equal(page.items.length, 50); assert.ok(page.items.every(item => item.status === null && item.fee === null));
});

test("a receipt of another branch or a malformed one proves nothing", async () => {
  for (const wrong of [{ blockHash: blockHash(20, 1) }, { gasUsed: "lots" }, { status: "0x2" }, { from: BOB }, { logs: null }]) {
    const { ask } = world({ retained: 10, tamper: ({ old, method, result }) => old && method === "eth_getTransactionReceipt" ? { ...result, ...wrong } : result });
    assert.equal((await ask(`transactions/${txHash(20, 1)}`)).status, null, JSON.stringify(wrong));
  }
});

test("a transaction of an abandoned block is never shown as included", async () => {
  const { ask } = world({ tamper: ({ method, params, result }) => method === "eth_getBlockByNumber" && Number(params[0]) === 150 ? { ...result, hash: blockHash(150, 1) } : result });
  await assert.rejects(ask(`transactions/${txHash(150, 1)}`), /Data source unavailable/);
  await assert.rejects(ask("transactions", "block_number=150&index=3"), /Data source unavailable/);
});

test("a reorganization during the read is settled by a second one", async () => {
  const { ask } = world({ tamper: ({ method, params, result, count }) => method === "eth_getBlockByNumber" && params[0] === hex(150) && count < 3 ? { ...result, hash: blockHash(150, 1) } : result });
  assert.equal((await ask(`transactions/${txHash(150, 1)}`)).status, "ok");
});

test("unknown, waiting and unreadable are three different answers", async () => {
  const waiting = `0x${"ef".repeat(32)}`;
  const { ask } = world({ special: { unknown: { [waiting]: { hash: waiting, blockHash: null, blockNumber: null, transactionIndex: null, from: ALICE, to: BOB, value: "0x1", gas: "0x5208", input: "0x", type: "0x2", nonce: "0x1" } } } });
  await assert.rejects(ask(`transactions/0x${"ab".repeat(32)}`), error => error.status === 404);
  const row = await ask(`transactions/${waiting}`);
  assert.equal(row.status, "pending"); assert.equal(row.block_number, null); assert.deepEqual((await ask(`transactions/${waiting}/logs`)).items, []);
  const behind = world({ stale: true });
  await assert.rejects(behind.ask("transactions"), /Data source unavailable/); await assert.rejects(behind.ask(`transactions/${txHash(20, 1)}`), /Data source unavailable/);
});

test("logs page by fifty and decode only the standards", async () => {
  const strange = { address: OTHER, topics: [topicId("Strange(uint256)")], data: `0x${word(1)}` };
  const { ask } = world({ special: { "150:1": { logs: [...Array.from({ length: 60 }, () => erc20()), strange] } } }), path = `transactions/${txHash(150, 1)}/logs`;
  const first = await ask(path), second = await ask(path, new URLSearchParams(first.next_page_params));
  assert.equal(first.items.length, 50); assert.equal(second.items.length, 11); assert.equal(second.next_page_params, null); assert.equal(second.items[0].index, first.items.at(-1).index + 1);
  assert.equal(first.items[0].decoded.method_call, "Transfer(address indexed from, address indexed to, uint256 value)"); assert.equal(first.items[0].topics.length, 4);
  assert.equal(second.items.at(-1).decoded, null); assert.equal(await ask(path, "foo=1"), undefined);
});

test("a batch longer than a page is cut between two ids and resumed there", async () => {
  const ids = Array.from({ length: 70 }, (_, i) => i + 1), { ask } = world({ special: { "150:1": { logs: [erc20(), batch(ids, ids)] } } });
  const pages = await walkPages(ask, `transactions/${txHash(150, 1)}/token-transfers`), rows = pages.flatMap(page => page.items);
  assert.equal(pages.length, 2); assert.deepEqual(rows.slice(1).map(row => row.total.token_id), ids.map(String));
  assert.equal(rows[0].token.symbol, "KNW"); assert.equal(rows[1].token.name, "Tok"); assert.equal(rows[1].token.decimals, null); assert.equal(rows[1].type, "token_minting");
  assert.equal((await ask(`transactions/${txHash(150, 1)}/token-transfers`, "type=ERC-20")).items.length, 1); assert.equal(await ask(`transactions/${txHash(150, 1)}/token-transfers`, "type=ERC-404"), undefined);
});

test("recent transfers stop at the edge of the kept logs and say it is a window", async () => {
  const { ask, calls } = world({ retained: 120 }), pages = await walkPages(ask, "token-transfers"), rows = pages.flatMap(page => page.items);
  assert.equal(rows.length, 120); assert.equal(rows.at(-1).block_number, HEAD - 119); assert.equal(new Set(rows.map(row => row.transaction_hash)).size, 120);
  // The node keeps less than usual here: the last page, which met the edge, states the shorter window.
  assert.deepEqual(pages.at(-1)._ink_window, { from_block: HEAD - 119, to_block: HEAD, blocks: 120, from_timestamp: "2023-11-14T22:14:41.000000Z" });
  assert.ok(pages.every(page => page._ink_window.to_block === HEAD)); assert.equal(calls.some(call => call.old), false);
});

test("user operations are read from the published entry points only", async () => {
  const event = { topics: [topicId("UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)"), `0x${word(77)}`, topic(ALICE), topic(ZERO)], data: `0x${[1, 1, 900, 800].map(word).join("")}` };
  const { ask } = world({ special: { "150:1": { logs: [{ ...event, address: "0x0000000071727de22e5e9d8baf0edac6f37da032" }] }, "151:1": { logs: [{ ...event, address: OTHER }] } } }), path = "proxy/account-abstraction/operations";
  const [operation] = (await ask(path, `transaction_hash=${txHash(150, 1)}`)).items;
  assert.equal(operation.fee, "900"); assert.equal(operation.status, true); assert.equal(operation.entry_point_version, "v0.7");
  assert.equal(await ask(path, `transaction_hash=${txHash(151, 1)}`), undefined); assert.equal(await ask(path, `sender=${ALICE}`), undefined);
  assert.deepEqual((await ask(path, `transaction_hash=${txHash(152, 1)}`)).items, []);
});

test("events that only resemble a standard stay undecoded", () => {
  assert.equal(transferStandard({ ...erc20(), data: "0x" }), null);
  assert.equal(decodeEvent({ ...erc20(), data: `0x${word(1)}${word(2)}` }), null);
  assert.deepEqual(logTransfers({ ...erc20(), topics: [TRANSFER, `0x${"1".repeat(64)}`, topic(BOB)] }), []);
  assert.deepEqual(logTransfers(batch([1, 2], [1])), []);
  const deposit = { topics: [topicId("Deposit(address,uint256)"), topic(BOB)], data: `0x${word(9)}` };
  assert.equal(logTransfers({ ...deposit, address: WETH })[0].from, ZERO); assert.deepEqual(logTransfers({ ...deposit, address: OTHER }), []);
  assert.equal(decodeEvent(null), null);
});

test("the search is answered from the chain alone, for every filter", async () => {
  const { family, now } = world(), chain = options => family.search(options);
  const all = async query => {
    const rows = []; let cursor = "";
    for (let i = 0; i < 100; i++) { const page = await queryTransactions(new URLSearchParams({ ...query, ...(cursor ? { cursor } : {}) }), { chain, softDeadline: now() + 1000, hasCode: async address => address === TOKEN }); rows.push(...page.items); if (!page.next_page_params) return rows; cursor = page.next_page_params.cursor; }
    throw new Error("endless paging");
  };
  assert.equal((await all({ status: "failed" })).length, 21);
  assert.equal((await all({ transaction_types: "ERC-20" })).length, 201);
  assert.equal((await all({ transaction_types: "ERC-721" })).length, 0);
  assert.equal((await all({ transaction_types: "COIN_TRANSFER", status: "success" })).length, 180);
  assert.equal((await all({ from_address_hashes_to_include: ALICE, to_address_hashes_to_include: BOB })).length, 201);
  const dated = await all({ age_from: new Date((T0 + 50) * 1000).toISOString(), age_to: new Date((T0 + 59) * 1000).toISOString() });
  assert.deepEqual([...new Set(dated.map(row => row.block_number))], [59, 58, 57, 56, 55, 54, 53, 52, 51, 50]); assert.equal("raw_input" in dated[0], false);
});

test("a search about results says when old results cannot be read", async () => {
  const { family, now } = world({ retained: 10 });
  const search = (query, archive) => queryTransactions(new URLSearchParams(query), { chain: options => family.search({ ...options, archive }), softDeadline: now() + 1000 });
  const failing = async () => { throw new Error("archive down"); };
  const first = await search({ status: "failed" }, failing);
  assert.equal(first.items.length, 1); assert.ok(first.next_page_params);
  await assert.rejects(search({ status: "failed", age_to: new Date((T0 + 100) * 1000).toISOString() }, failing), /oldResultsUnavailable/);
  // Without a question about the result, old rows are given and their status stays unknown.
  const plain = await search({ methods: "0xa9059cbb", age_to: new Date((T0 + 100) * 1000).toISOString() }, failing);
  assert.equal(plain.items.length, 25); assert.ok(plain.items.every(row => row.status === null));
});
