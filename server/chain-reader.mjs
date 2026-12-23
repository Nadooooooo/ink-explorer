// Chain facts at any height: our own node first, then public history providers for what it pruned.
//
// Our node keeps every block and transaction body, the current state, and about the last 10,000
// blocks of receipts, logs and past state. Older receipts, logs and state come from the history
// providers, in order. They never see a visitor's address or headers: only the call itself.
import { boundedJson } from "./bounded-json.mjs";

const PRUNED = /pruned|historical state|state .*not available|missing trie node|header not found|unknown block/i;
// Our node answers null for a receipt it pruned: only history can tell "pruned here" from "absent".
// Blocks and transactions are never pruned here, so their null is final. Check that a transaction
// exists (eth_getTransactionByHash) before reading its receipt: an unknown hash costs a history call.
const PRUNED_AS_NULL = new Set(["eth_getTransactionReceipt", "eth_getBlockReceipts"]);

/** One call failed. The message is for our log, never for a visitor. */
export class ChainReadError extends Error {
  constructor(message, code) { super(message); this.name = "ChainReadError"; this.code = code; }
}
/** The node or the providers cannot state this now. The message is a message key of the site. */
export class ChainUnavailableError extends Error {
  constructor(message = "Data source unavailable") { super(message); this.name = "ChainUnavailableError"; }
}

/**
 * @param {object} options
 * @param {string} options.localUrl       our node
 * @param {string[]} [options.historyUrls] history providers, tried in this order
 * @param {number} [options.allowance]    history calls per minute, all providers together
 */
export function createChainReader({ localUrl, historyUrls = [], fetcher = fetch, now = Date.now, timeoutMs = 6000, allowance = 1200, maxBytes = 16 * 1024 * 1024 }) {
  let id = 0, minute = 0, spent = 0;
  const paused = new Map();

  async function post(url, body, signal) {
    const deadline = AbortSignal.timeout(timeoutMs);
    const response = await fetcher(url, { method: "POST", redirect: "error", headers: { "content-type": "application/json" },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline, body: JSON.stringify(body) })
      // A refused connection says only "fetch failed": name the source that is missing.
      .catch(error => { throw signal?.aborted ? error : new ChainReadError("RPC endpoint is not answering"); });
    if (!response.ok) { await response.body?.cancel(); throw new ChainReadError(`RPC returned ${response.status}`, response.status); }
    return boundedJson(response, maxBytes, () => new ChainReadError("RPC answer too large"));
  }
  const unwrap = payload => {
    if (!payload || typeof payload !== "object" || payload.jsonrpc !== "2.0") throw new ChainReadError("Malformed RPC answer");
    if (payload.error) throw new ChainReadError(String(payload.error.message || "RPC error"), payload.error.code);
    if (!Object.hasOwn(payload, "result")) throw new ChainReadError("Malformed RPC answer");
    return payload.result;
  };
  const call = async (url, method, params, signal) => unwrap(await post(url, { jsonrpc: "2.0", id: ++id, method, params }, signal));
  const pruned = error => error instanceof ChainReadError && (error.code === 4444 || PRUNED.test(error.message));

  /** One call to our node. */
  const local = (method, params = [], signal) => call(localUrl, method, params, signal);

  /** Several calls to our node in one request. Answers keep the order asked; a failed call is an Error in its place. */
  async function batch(calls, signal) {
    if (!calls.length) return [];
    const first = id + 1;
    const body = calls.map(([method, params = []]) => ({ jsonrpc: "2.0", id: ++id, method, params }));
    const answers = await post(localUrl, body, signal);
    if (!Array.isArray(answers)) throw new ChainReadError("Malformed RPC batch answer");
    const byId = new Map(answers.map(answer => [answer?.id, answer]));
    return calls.map((_, index) => { try { return unwrap(byId.get(first + index)); } catch (error) { return error; } });
  }

  /** One call to the history providers. Throws when none answers or the minute's allowance is spent. */
  async function history(method, params = [], signal) {
    const at = now(), current = Math.floor(at / 60000);
    if (current !== minute) { minute = current; spent = 0; }
    let last = new ChainReadError("No history provider configured");
    for (const url of historyUrls) {
      if ((paused.get(url) || 0) > at) continue;
      if (spent >= allowance) throw new ChainReadError("History allowance spent; retry shortly", 429);
      spent++;
      try { return await call(url, method, params, signal); }
      catch (error) {
        if (signal?.aborted) throw error;
        last = error;
        // A provider that refuses or fails rests; an answer "this call is wrong" is final for all of them.
        if (error instanceof ChainReadError && [-32600, -32601, -32602, 3].includes(error.code)) throw error;
        paused.set(url, at + (error?.code === 429 || error?.code === -32005 ? 30000 : 10000));
      }
    }
    throw last;
  }

  /** Our node, then history for what it no longer keeps. */
  async function read(method, params = [], signal) {
    let value;
    try { value = await local(method, params, signal); }
    catch (error) {
      if (signal?.aborted || !pruned(error) || !historyUrls.length) throw error;
      return history(method, params, signal);
    }
    // History down: the receipt is unknown, not absent. The error says so; null would lie.
    if (value === null && PRUNED_AS_NULL.has(method) && historyUrls.length) return history(method, params, signal);
    return value;
  }

  return { local, batch, history, read, pruned };
}
