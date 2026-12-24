// What one answer may cost: identical reads are shared, and lists that did not change are not built again.
import assert from "node:assert/strict";
import test from "node:test";
import { createAnswerCache } from "../server/answer-cache.mjs";
import { createCanonicalFeed } from "../server/canonical-feed.mjs";
import { createLiveIdentities } from "../server/live-identities.mjs";

const tick = () => new Promise(resolve => setImmediate(resolve));

function answers() {
  const state = { clock: 1000, recorded: [] };
  const cached = createAnswerCache({ now: () => state.clock, limit: 3, record: freshness => state.recorded.push(freshness.at),
    observe: async loader => ({ value: await loader(), freshness: { at: state.clock } }) });
  return { state, cached };
}

test("readers of the same moment share one read, and each answer carries its age", async () => {
  const { state, cached } = answers();
  let reads = 0, finish;
  const load = () => { reads++; return new Promise(resolve => { finish = resolve; }); };
  const readers = Array.from({ length: 50 }, () => cached("page", 2000, load));
  finish("first");
  assert.deepEqual(await Promise.all(readers), Array(50).fill("first"));
  assert.equal(reads, 1);
  assert.deepEqual(state.recorded, Array(50).fill(1000));
  state.clock += 1999; assert.equal(await cached("page", 2000, load), "first");
  state.clock += 1;
  const next = cached("page", 2000, load); finish("second");
  assert.equal(await next, "second", "an ended answer is read again");
  assert.equal(reads, 2);
});

test("a failed read reaches everybody who waited and is never kept", async () => {
  const { cached } = answers();
  let reads = 0;
  const fail = async () => { reads++; await tick(); throw new Error("node down"); };
  for (const result of await Promise.allSettled([cached("a", 9999, fail), cached("a", 9999, fail)])) assert.equal(result.reason?.message, "node down");
  assert.equal(reads, 1);
  assert.equal(await cached("a", 9999, async () => "back"), "back");
});

test("the number of kept answers is bounded", async () => {
  const { cached } = answers();
  let reads = 0;
  for (const key of ["a", "b", "c", "d", "d", "a"]) await cached(key, 9999, async () => ++reads);
  assert.equal(reads, 5, "the oldest answer left, the newest stayed");
});

test("a name is announced when it is learned or changes, not when it is read again unchanged", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  let name = "Router", changes = 0;
  const hash = `0x${"1".repeat(40)}`, snapshot = { transactions: [{ hash: "a", to: { hash } }] };
  const names = createLiveIdentities({ get: async () => ({ hash, name, is_contract: true }), onChange: () => changes++ });
  const look = async () => { names.apply(snapshot); await tick(); t.mock.timers.tick(300000); };
  await look(); assert.equal(changes, 1);
  await look(); assert.equal(changes, 1);
  name = "Router v2";
  await look(); assert.equal(changes, 2);
  names.close();
});

test("a new head makes the rows of its own block only, and late receipts complete the rows already made", async () => {
  const hash = number => `0x${number.toString(16).padStart(64, "0")}`, account = `0x${"2".repeat(40)}`;
  let holdReceipts = true;
  const block = number => ({ hash: hash(number), parentHash: hash(number - 1), number: `0x${number.toString(16)}`, timestamp: "0x1", gasUsed: "0x1", gasLimit: "0x2", size: "0x1",
    transactions: [{ hash: hash(1000 + number), from: account, to: account, value: "0x0", transactionIndex: "0x0" }] });
  const rpc = async (method, [id]) => {
    if (method === "eth_getBlockReceipts") return holdReceipts ? null : [{ blockHash: id, transactionHash: hash(1000 + Number(id)), status: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", l1Fee: "0x0", logs: [] }];
    return block(Number(id));
  };
  const feed = createCanonicalFeed({ rpc, onUpdate: () => {}, window: 5, receiptGrace: 0 });
  await feed.accept(block(20)); await tick();
  const first = feed.snapshot();
  assert.equal(first.transactions[0].status, null);
  holdReceipts = false;
  await feed.accept(block(21)); await tick(); await tick();
  const second = feed.snapshot();
  assert.equal(second.block.height, 21);
  assert.equal(second.transactions[0].status, "ok");
  assert.strictEqual(second.blocks[1], first.blocks[0], "the block of the head before is not made again");
});
