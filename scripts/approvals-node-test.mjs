import assert from "node:assert/strict";
import { test } from "node:test";
import { zeroPadValue, id } from "ethers";
import { createApprovals, approvalTopics } from "../server/approvals.mjs";
import { IndexUnavailableError } from "../server/index-source.mjs";

const HEAD = 50_000, owner = `0x${"1".repeat(40)}`, token = `0x${"4".repeat(40)}`, spender = `0x${"5".repeat(40)}`;
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const hex = value => `0x${value.toString(16)}`, word = value => `0x${BigInt(value).toString(16).padStart(64, "0")}`;
const approval = (block, by = owner, to = spender) => ({ address: token, topics: [approvalTopics[0], zeroPadValue(by, 32), zeroPadValue(to, 32)], data: word(9), blockNumber: hex(block), logIndex: "0x1", blockHash: word(block), transactionHash: word(block), blockTimestamp: "0x1", removed: false });

function setup({ index, logs = [], tokens = [token], allowance = () => word(0), withChain = true } = {}) {
  const asked = [], chainCalls = [];
  const fetcher = async (_url, init) => {
    const { method } = JSON.parse(init.body);
    const result = { eth_chainId: "0xdef1", eth_syncing: false, eth_getBlockByNumber: { number: hex(HEAD), hash: word(HEAD), timestamp: hex(Math.floor(Date.now() / 1000)) } }[method];
    return Response.json({ jsonrpc: "2.0", id: 1, result });
  };
  const answer = ([method, params]) => {
    chainCalls.push([method, params]);
    if (method === "eth_call") return allowance(params[0]);
    const [{ topics, fromBlock, toBlock }] = params;
    return logs.filter(log => Number(log.blockNumber) >= Number(fromBlock) && Number(log.blockNumber) <= Number(toBlock) && (!topics[1] || topics[1] === log.topics[1]));
  };
  const chain = { batch: async calls => calls.map(answer), local: async (...call) => answer(call), pruned: () => false };
  const indexSource = { fetch: async (url, init) => { asked.push([url, init]); return index(url); } };
  const sent = {};
  const service = createApprovals({ chainId: 57073, localUrl: "http://local", publicUrl: "http://public", logsUrl: "https://index/api", filtersUrl: "https://index/api/v2/advanced-filters", fetcher, indexSource,
    ...(withChain ? { chain, knownTokens: async () => tokens.map(address_hash => ({ address_hash, type: "ERC-20" })) } : {}), send: (_res, status, body, headers) => Object.assign(sent, { status, body, headers }) });
  return { service, asked, chainCalls, sent };
}
const closed = () => { throw new IndexUnavailableError("challenge"); };

test("an open index is asked through the index source, with its address as text", async () => {
  const { service, asked, chainCalls } = setup({ index: () => Response.json({ status: "0", message: "No logs found", result: [] }) });
  const answer = await service.events(owner, new URLSearchParams());
  assert.deepEqual([answer.complete, answer.source, asked.length], [true, "index-events", 2]);
  assert(asked.every(([url]) => typeof url === "string" && url.startsWith("https://index/api?module=logs")));
  assert.equal(chainCalls.length, 0);
});

test("a closed index: recent events and current allowances, marked partial with what was checked", async () => {
  const allowance = call => word(call.data.toLowerCase().includes(PERMIT2.slice(2)) ? 3 : 0);
  const { service, asked } = setup({ index: closed, logs: [approval(HEAD - 3), approval(HEAD - 9000), approval(HEAD - 1, `0x${"7".repeat(40)}`, `0x${"8".repeat(40)}`)], allowance });
  const answer = await service.events(owner, new URLSearchParams());
  assert.equal(asked.length, 1, "a refusal stops the requests behind it");
  assert.deepEqual([answer.complete, answer.partial, answer.source, answer.next], [false, true, "node", null]);
  assert.deepEqual(answer.items.map(item => [item.token, item.spender, item.block]), [[token, spender, HEAD - 3], [token, PERMIT2, null]]);
  assert.equal(answer.window.blocks, 9900);
  // Permit2 and the two contracts approved lately, on one known token.
  assert.deepEqual(answer.pairs, { tokens: 1, spenders: 3, checked: 3 });
});

test("the allowance checks are bounded and a token that reverts is not a permission", async () => {
  const tokens = Array.from({ length: 400 }, (_, index) => `0x${(index + 1).toString(16).padStart(40, "0")}`);
  const logs = Array.from({ length: 60 }, (_, index) => approval(HEAD - index, `0x${"7".repeat(40)}`, `0x${(index + 900).toString(16).padStart(40, "0")}`));
  const { service, chainCalls } = setup({ index: closed, tokens, logs, allowance: () => new Error("execution reverted") });
  const answer = await service.events(owner, new URLSearchParams());
  assert.equal(chainCalls.filter(([method]) => method === "eth_call").length, 1000);
  assert.deepEqual([answer.items.length, answer.pairs.checked], [0, 0]);
});

test("without a node answer the closure is named by its message key", async () => {
  const { service, sent } = setup({ index: closed, withChain: false });
  await service.handler({ method: "GET", headers: {}, socket: { remoteAddress: "127.0.0.1" } }, {}, new URL(`http://x/api/approvals/${owner}/events`));
  assert.deepEqual([sent.status, sent.body], [503, { error: "indexUnavailable", reason: "challenge" }]);
  assert.equal(sent.headers["retry-after"], undefined);
  assert.equal(id("Approval(address,address,uint256)"), approvalTopics[0]);
});

test("a node or a provider that fails gives a message key, never its own words", async () => {
  const sent = {}, get = { method: "GET", headers: {}, socket: { remoteAddress: "127.0.0.1" } };
  const ask = async (fetcher, query = "") => {
    const service = createApprovals({ chainId: 57073, localUrl: "http://local", publicUrl: "http://public", logsUrl: "https://index/api", filtersUrl: "https://index/filters", fetcher,
      send: (_res, status, body) => Object.assign(sent, { status, body }) });
    await service.handler(get, {}, new URL(`http://x/api/approvals/${owner}/events${query}`));
    return [sent.status, sent.body];
  };
  for (const fetcher of [async () => { throw new TypeError("fetch failed"); }, async () => Response.json({ jsonrpc: "2.0", id: 1, error: { message: "Invalid internal state at 10.0.0.1" } }), async () => new Response("<html>")])
    assert.deepEqual(await ask(fetcher), [502, { error: "Data source unavailable" }]);
});
