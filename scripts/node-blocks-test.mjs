import assert from "node:assert/strict";
import { test } from "node:test";
import { createBlocksFamily, blockRow, readReceipts, validBlock } from "../server/node/blocks.mjs";
import { party } from "../server/node/parties.mjs";
import { PAGE_SIZE } from "../server/node/query.mjs";

const hex = value => `0x${value.toString(16)}`;
const hash = value => `0x${value.toString(16).padStart(64, "0")}`;
const address = value => `0x${value.toString(16).padStart(40, "0")}`;
const VAULT = "0x4200000000000000000000000000000000000011";
const txHash = (height, index) => hash(height * 1000 + index + 0x7000000);

function transaction(height, index) {
  return { hash: txHash(height, index), from: address(9), to: address(100 + index), value: index ? "0x5" : "0x0", input: index % 2 ? "0xa9059cbb00" : "0x", type: "0x2",
    gas: "0x5208", gasPrice: "0x6e", maxFeePerGas: "0xc8", maxPriorityFeePerGas: "0xa", nonce: hex(index), transactionIndex: hex(index) };
}
function block(height, full, count) {
  return { hash: hash(height + 1), parentHash: hash(height), number: hex(height), timestamp: hex(1_700_000_000 + height), miner: VAULT, gasUsed: hex(count * 1000), gasLimit: hex(30_000_000),
    size: "0x400", baseFeePerGas: "0x64", difficulty: "0x0", nonce: "0x0000000000000000", extraData: "0x01000000fa000000060000000000000000", uncles: [], withdrawals: [],
    transactions: Array.from({ length: count }, (_, index) => full ? transaction(height, index) : txHash(height, index)) };
}
const receipts = (height, count) => Array.from({ length: count }, (_, index) => ({ blockHash: hash(height + 1), transactionHash: txHash(height, index), type: "0x2",
  gasUsed: hex(1000), effectiveGasPrice: "0x6e", l1Fee: "0x7", status: index === 2 ? "0x0" : "0x1", contractAddress: null, logs: [] }));

function family({ head = 200, count = () => 3, synced = true, code = { [VAULT]: "0x60", [address(101)]: "0x60" }, override = () => undefined, history, ...options } = {}) {
  const calls = [];
  const one = (method, params = []) => {
    calls.push([method, ...params]);
    const forced = override(method, params);
    if (forced !== undefined) return forced;
    if (method === "eth_blockNumber") return hex(head);
    if (method === "eth_getCode") return code[params[0]] ?? "0x";
    if (method === "eth_getBlockReceipts") { const height = Number(BigInt(params[0])) - 1; return receipts(height, count(height)); }
    const height = method === "eth_getBlockByHash" ? Number(BigInt(params[0])) - 1 : Number(BigInt(params[0]));
    return height >= 0 && height <= head ? block(height, params[1], count(height)) : null;
  };
  const settle = value => { if (value instanceof Error) throw value; return value; };
  const chain = { local: async (method, params) => settle(one(method, params)), batch: async list => list.map(([method, params]) => one(method, params)),
    read: async (method, params) => { if (history) { calls.push(["history", ...params]); return history(params); } return settle(one(method, params)); } };
  const made = createBlocksFamily({ chain, live: () => ({ network: { online: true, synced }, head }), networkSnapshot: async () => ({}), cached: (_key, _ttl, load) => load(), 
    tokens: { list: async () => [{ address_hash: address(102), name: "Known" }] }, communityTags: { enrich: async value => value.hash === address(103) ? { ...value, name: "Tagged" } : value }, ...options });
  return { calls, get: (suffix, query = "") => made.answer({ suffix, params: new URLSearchParams(query) }), family: made };
}
const status = code => error => error.name === "UpstreamHttpError" && error.status === code;

test("the family owns exactly the block paths", () => {
  const { family: made } = family();
  assert.equal(made.policy, "node-first");
  for (const suffix of ["blocks", "blocks/0", `blocks/${hash(5)}`, "blocks/12/transactions"]) assert.ok(made.match(suffix), suffix);
  for (const suffix of ["blocks/optimism-batch/3", "blocks/x", "transactions", "blocks/12/logs"]) assert.ok(!made.match(suffix), suffix);
});

test("the list pages from the head down to block 0 without a gap or a repeat", async () => {
  const { get } = family({ head: 119 }), heights = [];
  let query = "", pages = 0;
  for (;;) {
    const page = await get("blocks", query);
    heights.push(...page.items.map(item => item.height)); pages++;
    if (!page.next_page_params) break;
    query = String(new URLSearchParams(page.next_page_params));
  }
  assert.equal(pages, 3);
  assert.deepEqual(heights, Array.from({ length: 120 }, (_, index) => 119 - index));
});

test("list edges: exact page, cursor at 0 and 1, cursor above the head, wrong cursor", async () => {
  const exact = await family({ head: PAGE_SIZE - 1 }).get("blocks");
  assert.equal(exact.items.length, PAGE_SIZE); assert.equal(exact.next_page_params, null);
  const { get } = family();
  assert.deepEqual(await get("blocks", "block_number=0"), { items: [], next_page_params: null });
  assert.deepEqual((await get("blocks", "block_number=1")).items.map(item => item.height), [0]);
  assert.equal((await get("blocks", "block_number=999999")).items[0].height, 200);
  await assert.rejects(get("blocks", "block_number=abc"), status(422));
});

test("replaced and uncle blocks, and the head of a node still syncing, are declined", async () => {
  const { get, calls } = family();
  assert.equal(await get("blocks", "type=reorg"), undefined);
  assert.equal(await get("blocks", "type=uncle"), undefined);
  assert.equal(calls.length, 0);
  assert.ok(await get("blocks", "type=block"));
  assert.equal(await family({ synced: false }).get("blocks"), undefined);
});

test("a list keeps its blocks when receipts are missing, and never asks history", async () => {
  const { get, calls } = family({ override: method => method === "eth_getBlockReceipts" ? new Error("pruned") : undefined, history: () => null });
  const page = await get("blocks");
  assert.equal(page.items.length, PAGE_SIZE); assert.equal(page.items[0].transaction_fees, null);
  assert.ok(!calls.some(([method]) => method === "history"));
});

test("a malformed or discontinuous range is declined", async () => {
  assert.equal(await family({ override: (method, params) => method === "eth_getBlockByNumber" && params[0] === hex(190) ? { hash: "0x1" } : undefined }).get("blocks"), undefined);
  assert.equal(await family({ override: (method, params) => method === "eth_getBlockByNumber" && params[0] === hex(190) ? { ...block(190, false, 3), hash: hash(5) } : undefined }).get("blocks"), undefined);
  assert.equal(await family({ override: () => new Error("node down") }).get("blocks"), undefined);
});

test("one block: fees, burnt fees, tips and reward follow the chain", async () => {
  const value = await family().get("blocks/100");
  assert.equal(value.height, 100); assert.equal(value.type, "block"); assert.equal(value.transactions_count, 3);
  assert.equal(value.burnt_fees, String(100 * 3000)); assert.equal(value.transaction_fees, String(110 * 3000)); assert.equal(value.priority_fee, String(10 * 3000));
  assert.deepEqual(value.rewards, [{ reward: "30000", type: "Miner Reward" }]);
  assert.equal(value.miner.name, "SequencerFeeVault"); assert.equal(value.withdrawals_count, 0); assert.equal(value.optimism, null);
  assert.equal(value.timestamp, "2023-11-14T22:15:00.000000Z"); assert.equal(value._ink_source, "node");
  assert.equal((await family().get(`blocks/${hash(101)}`)).height, 100);
});

test("one block: no receipts leaves the fees unknown, an empty block has none", async () => {
  const unknown = await family({ history: () => { throw new Error("down"); } }).get("blocks/100");
  assert.equal(unknown.transaction_fees, null); assert.equal(unknown.priority_fee, null); assert.equal(unknown.rewards, null); assert.equal(unknown.burnt_fees, "300000");
  const { get, calls } = family({ count: () => 0, history: () => { throw new Error("must not be asked"); } });
  assert.equal((await get("blocks/0")).transaction_fees, "0");
  assert.ok(!calls.some(([method]) => method === "history"));
});

test("slow receipts do not hold the page, and are there at the next look", async () => {
  let release; const slow = new Promise(resolve => { release = resolve; });
  const { get, calls } = family({ history: () => slow, receiptsWait: 10 });
  assert.equal((await get("blocks/100")).transaction_fees, null);
  release(receipts(100, 3)); await slow; await new Promise(resolve => setImmediate(resolve));
  assert.equal((await get("blocks/100")).transaction_fees, "330000");
  assert.equal(calls.filter(([method]) => method === "history").length, 1);
});

test("a block not there: 404 above the head, declined for an unknown hash or a syncing node", async () => {
  await assert.rejects(family().get("blocks/201"), status(404));
  await assert.rejects(family().get("blocks/99999999999999999999"), status(404));
  await assert.rejects(family().get("blocks/201/transactions"), status(404));
  assert.equal(await family().get(`blocks/${hash(5000)}`), undefined);
  assert.equal(await family({ synced: false }).get("blocks/201"), undefined);
  assert.equal(await family({ override: () => new Error("node down") }).get("blocks/100"), undefined);
});

test("a hash the chain replaced is marked as such", async () => {
  const value = await family({ override: method => method === "eth_getBlockByNumber" ? { ...block(100, false, 3), hash: hash(77) } : undefined }).get(`blocks/${hash(101)}`);
  assert.equal(value.type, "reorg");
});

test("transactions of a block page in block order, with their result and fee", async () => {
  const { get } = family({ count: () => 101 });
  const first = await get("blocks/100/transactions");
  assert.deepEqual(first.next_page_params, { block_number: 100, index: 49 });
  const second = await get("blocks/100/transactions", "block_number=100&index=49"), last = await get("blocks/100/transactions", "index=99");
  assert.deepEqual([...first.items, ...second.items, ...last.items].map(item => item.position), Array.from({ length: 101 }, (_, index) => index));
  assert.equal(last.next_page_params, null);
  const [plain, called, failed] = first.items;
  assert.equal(plain.status, "ok"); assert.equal(plain.result, "success"); assert.deepEqual(plain.transaction_types, []); assert.equal(plain.method, null);
  assert.deepEqual(called.fee, { type: "actual", value: String(110 * 1000 + 7) }); assert.equal(called.priority_fee, "10000"); assert.equal(called.transaction_burnt_fee, "100000");
  assert.deepEqual(called.transaction_types, ["coin_transfer", "contract_call"]); assert.equal(called.method, "0xa9059cbb"); assert.equal(called.to.is_contract, true);
  assert.equal(failed.status, "error"); assert.equal(called.confirmations, 101);
  await assert.rejects(get("blocks/100/transactions", "index=-1"), status(422));
});

test("the addresses of a block page are those of a transaction page: names, code, and null for the unknown", async () => {
  const created = address(500);
  const { get } = family({ count: () => 5, override: (method, params) => 
    method === "eth_getBlockReceipts" ? receipts(100, 5).map((item, index) => index === 4 ? { ...item, contractAddress: created } : item)
      : method === "eth_getBlockByNumber" && params[1] ? (value => ({ ...value, transactions: value.transactions.map((tx, index) => index === 4 ? { ...tx, to: null } : index === 0 ? { ...tx, to: "0x4200000000000000000000000000000000000016" } : tx) }))(block(100, true, 5)) : undefined });
  const { items } = await get("blocks/100/transactions");
  assert.deepEqual(items[1].from, party(address(9), { is_contract: false }));
  assert.deepEqual(items.map(item => item.to?.name), ["L2ToL1MessagePasser", null, "Known", "Tagged", undefined]);
  assert.deepEqual(items[4].created_contract, party(created, { is_contract: true }));
  assert.deepEqual((await get("blocks/100")).miner, party(VAULT, { is_contract: true, name: "SequencerFeeVault" }));
  const { get: unread } = family({ override: method => method === "eth_getCode" ? new Error("node down") : undefined });
  assert.equal((await unread("blocks/100/transactions")).items[1].to.is_contract, null, "code nobody read is unknown, not absent");
});

test("transactions without receipts keep their body and an unknown result; a malformed body is declined", async () => {
  const [row] = (await family({ history: () => null }).get("blocks/100/transactions")).items;
  assert.equal(row.status, null); assert.equal(row.result, null); assert.equal(row.fee, null); assert.equal(row.gas_price, "110");
  assert.equal(await family({ override: method => method === "eth_getBlockByNumber" ? { ...block(100, true, 1), transactions: [{ hash: "0x1" }] } : undefined }).get("blocks/100/transactions"), undefined);
});

test("receipts that do not account for the whole block are refused", () => {
  const whole = block(100, false, 3), good = receipts(100, 3);
  assert.ok(readReceipts(whole, good));
  assert.equal(readReceipts(whole, null), null);
  assert.equal(readReceipts(whole, good.slice(1)), null);
  assert.equal(readReceipts(whole, good.map(item => ({ ...item, blockHash: hash(3) }))), null);
  assert.equal(readReceipts(whole, good.map(item => ({ ...item, gasUsed: "0x1" }))), null);
  assert.equal(readReceipts(whole, [good[0], good[1], good[1]]), null);
});

test("ratios stay unknown when a block does not state what they need", () => {
  const row = blockRow({ ...block(1, false, 1), extraData: "0x", baseFeePerGas: undefined, withdrawals: undefined });
  assert.equal(row.gas_target_percentage, null); assert.equal(row.burnt_fees, null); assert.equal(row.withdrawals_count, null);
  assert.ok(!validBlock({ ...block(1, false, 1), gasUsed: "12" })); assert.ok(!validBlock(null));
});
