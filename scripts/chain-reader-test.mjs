import assert from "node:assert/strict";
import { test } from "node:test";
import { createChainReader, ChainReadError } from "../server/chain-reader.mjs";

function reader(answers, options = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const one = item => { const made = answers(url, item.method, item.params); return made instanceof Error ? { jsonrpc: "2.0", id: item.id, error: { code: made.code, message: made.message } } : { jsonrpc: "2.0", id: item.id, result: made }; };
    const payload = Array.isArray(body) ? body.map(one).reverse() : one(body);
    if (payload?.result === "HTTP500") return new Response("x", { status: 500 });
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { chain: createChainReader({ localUrl: "http://local", historyUrls: ["http://a", "http://b"], fetcher, ...options }), calls };
}
const rpcError = (code, message) => Object.assign(new Error(message), { code });

test("the local answer is used when the node has it", async () => {
  const { chain, calls } = reader(() => "0x1");
  assert.equal(await chain.read("eth_getBalance", ["0x0", "latest"]), "0x1");
  assert.equal(calls.length, 1);
});

test("pruned state goes to history, in order, and a failing provider rests", async () => {
  const { chain, calls } = reader((url) => url === "http://local" ? rpcError(4444, "pruned history unavailable") : url === "http://a" ? "HTTP500" : "0x2");
  assert.equal(await chain.read("eth_getBalance", ["0x0", "0x1"]), "0x2");
  assert.deepEqual(calls.map(call => call.url), ["http://local", "http://a", "http://b"]);
  assert.equal(await chain.read("eth_getBalance", ["0x0", "0x1"]), "0x2");
  assert.deepEqual(calls.slice(3).map(call => call.url), ["http://local", "http://b"]);
});

test("a null receipt is asked to history; a null block or transaction is final", async () => {
  const { chain, calls } = reader((url, method) => url === "http://local" ? null : method === "eth_getTransactionReceipt" ? { status: "0x1" } : "unexpected");
  assert.deepEqual(await chain.read("eth_getTransactionReceipt", ["0x1"]), { status: "0x1" });
  assert.equal(await chain.read("eth_getTransactionByHash", ["0x1"]), null);
  assert.equal(await chain.read("eth_getBlockByNumber", ["0x1", false]), null);
  assert.equal(calls.filter(call => call.url !== "http://local").length, 1);
});

test("history down: an unknown receipt is an error, never a false null", async () => {
  const { chain } = reader((url) => url === "http://local" ? null : "HTTP500");
  await assert.rejects(chain.read("eth_getTransactionReceipt", ["0x1"]), ChainReadError);
});

test("an invalid call is refused once, not retried on every provider", async () => {
  const { chain, calls } = reader((url) => url === "http://local" ? rpcError(4444, "pruned history unavailable") : rpcError(-32602, "invalid params"));
  await assert.rejects(chain.read("eth_getLogs", [{}]), error => error.code === -32602);
  assert.equal(calls.length, 2);
});

test("other local errors are not sent to history", async () => {
  const { chain, calls } = reader((url) => rpcError(-32000, "execution reverted"));
  await assert.rejects(chain.read("eth_call", [{}, "latest"]), /execution reverted/);
  assert.equal(calls.length, 1);
});

test("a batch keeps the order asked and places errors where they belong", async () => {
  const { chain } = reader((url, method, params) => method === "eth_getCode" ? rpcError(-32000, "boom") : params[0]);
  const answers = await chain.batch([["eth_getBalance", ["a"]], ["eth_getCode", ["b"]], ["eth_getBalance", ["c"]]]);
  assert.equal(answers[0], "a");
  assert.ok(answers[1] instanceof ChainReadError);
  assert.equal(answers[2], "c");
});

test("the history allowance bounds what a minute can cost", async () => {
  const { chain } = reader((url) => url === "http://local" ? rpcError(4444, "pruned") : "0x1", { allowance: 2 });
  await chain.read("eth_getBalance", ["0x0", "0x1"]);
  await chain.read("eth_getBalance", ["0x0", "0x1"]);
  await assert.rejects(chain.read("eth_getBalance", ["0x0", "0x1"]), error => error.code === 429);
});
