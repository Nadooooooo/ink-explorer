import assert from "node:assert/strict";
import { test } from "node:test";
import { boundedJson } from "../server/bounded-json.mjs";
import { remember } from "../server/bounded-map.mjs";
import { createChainReader } from "../server/chain-reader.mjs";
import { isAddress, isData, isHash, isoTime, integer, paddedInteger, paddedQuantity, quantity, toHex, word, wordValue } from "../server/chain-values.mjs";
import { onlyKnown, position } from "../server/node/query.mjs";
import { createTransactionCore } from "../server/transaction-core.mjs";

test("values of the chain are read exactly or not at all", () => {
  assert.equal(quantity("0x0"), 0n); assert.equal(quantity("0x1F"), 31n); assert.equal(integer("0x10"), 16);
  for (const value of ["0x", "0x01", "1", "0xg", 1, null, undefined, `0x1${"0".repeat(65)}`]) assert.equal(quantity(value), null, String(value));
  assert.equal(paddedQuantity("0x01"), 1n); assert.equal(paddedInteger(`0x${word(7)}`), 7); assert.equal(paddedQuantity(`0x${"0".repeat(65)}`), null);
  assert.equal(integer("0x20000000000000"), null, "beyond what a number holds exactly");
  assert.equal(wordValue(`0x${word(5)}`), 5n); assert.equal(wordValue("0x5"), null); assert.equal(toHex(255), "0xff");
  assert.ok(isAddress(`0x${"aB".repeat(20)}`)); assert.ok(isHash(`0x${word(1)}`)); assert.ok(isData("0x")); assert.ok(isData("0x00ff"));
  for (const value of ["0x1", undefined, [`0x${"1".repeat(40)}`]]) { assert.equal(isAddress(value), false); assert.equal(isHash(value), false); }
  assert.equal(isData("0x0"), false);
  assert.equal(isoTime(1_700_000_000), "2023-11-14T22:13:20.000000Z");
});

test("a bounded map keeps the entries written last", () => {
  const map = new Map();
  for (const key of ["a", "b", "a", "c"]) remember(map, key, key, 2);
  assert.deepEqual([...map.keys()], ["a", "c"], "writing an entry again makes it the newest");
});

/** An endless answer that does not state its length; `sent` counts what was really read of it. */
function endless() {
  const state = { sent: 0, closed: false }, chunk = new Uint8Array(1024).fill(32);
  const body = new ReadableStream({ pull(controller) { state.sent += chunk.length; controller.enqueue(chunk); }, cancel() { state.closed = true; } });
  return { state, response: new Response(body, { status: 200 }) };
}

test("a body larger than the limit is refused while it is read, without a stated length", async () => {
  const { state, response } = endless();
  assert.equal(response.headers.get("content-length"), null);
  await assert.rejects(boundedJson(response, 10_000, () => new Error("too large")), /too large/);
  assert.ok(state.sent <= 12 * 1024, `read ${state.sent}`); assert.equal(state.closed, true);
  const stated = new Response("[1]", { headers: { "content-length": "50000" } });
  await assert.rejects(boundedJson(stated, 10_000, () => new Error("too large")), /too large/);
  assert.deepEqual(await boundedJson(new Response('{"name":"é₮"}'), 100, () => new Error("too large")), { name: "é₮" });
  await assert.rejects(boundedJson(new Response(null), 100, () => new Error("too large")), SyntaxError);
});

test("the reader of the node stops an endless answer too", async () => {
  const { state, response } = endless();
  await assert.rejects(createChainReader({ localUrl: "http://node", maxBytes: 5000, fetcher: async () => response }).local("eth_getLogs", [{}]), /RPC answer too large/);
  assert.ok(state.sent <= 8 * 1024); assert.equal(state.closed, true);
});

test("the first record of a new transaction is read from bounded answers of the node", async () => {
  const now = 1_700_000_000_000, hash = `0x${word(9)}`, id = `0x${word(8)}`, from = `0x${"1".repeat(40)}`, to = `0x${"2".repeat(40)}`;
  const block = { number: "0x10", hash, timestamp: toHex(now / 1000 - 1), transactions: [id] };
  const answers = { eth_chainId: "0xdef1", eth_syncing: false, eth_getBlockByNumber: block,
    eth_getTransactionByHash: { hash: id, blockHash: hash, blockNumber: "0x10", transactionIndex: "0x0", from, to, value: "0x5", nonce: "0x1", gas: "0x5208", input: "0x", type: "0x2" },
    eth_getTransactionReceipt: { transactionHash: id, blockHash: hash, blockNumber: "0x10", transactionIndex: "0x0", from, to, gasUsed: "0x5208", effectiveGasPrice: "0xa", l1Fee: "0x3", status: "0x1", type: "0x2", contractAddress: null } };
  const read = respond => createTransactionCore({ chainId: 57073, localUrl: "http://node", now: () => now, fetcher: async (_url, init) => respond(answers[JSON.parse(init.body).method]) })(id);
  const reply = result => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  const record = await read(reply);
  assert.deepEqual([record.hash, record.block_number, record.status, record.value, record.timestamp], [id, 16, "ok", "5", "2023-11-14T22:13:19.000000Z"]);
  assert.equal(await read(() => endless().response), null);
  assert.equal(await read(() => new Response("busy", { status: 503 })), null);
});

test("a page position is whole, absent or not understood; an unknown parameter is seen", () => {
  const read = query => position(new URLSearchParams(query), ["block_number", "index"]);
  assert.deepEqual(read("block_number=12&index=0"), [12, 0]); assert.equal(read("filter=to"), null);
  for (const query of ["block_number=12", "index=1", "block_number=-1&index=0", "block_number=1e3&index=0", `block_number=${"9".repeat(16)}&index=0`, "block_number=&index="]) assert.equal(read(query), undefined, query);
  assert.equal(onlyKnown(new URLSearchParams("a=1&b=2"), ["a", "b"]), true); assert.equal(onlyKnown(new URLSearchParams("a=1&c=2"), ["a", "b"]), false);
});
