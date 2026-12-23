// The Blockscout index: which address serves it, with which key, whether it answers now, and what a
// call costs.
//
// Since 2026-07-01 Blockscout serves programs through https://api.blockscout.com with a key
// (docs.blockscout.com/devs/pro-api). The instance hosts answer a program with a browser challenge
// (403, `cf-mitigated: challenge`). This module never tries to pass that challenge: without a key the
// index is simply closed, and the explorer answers from its own node (server/node/).
import { readFileSync, watchFile, unwatchFile } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Thrown instead of a request when the index cannot be asked. `reason` is one of REASONS. */
export class IndexUnavailableError extends Error {
  constructor(reason) {
    super("indexUnavailable");
    this.name = "IndexUnavailableError";
    this.reason = reason;
  }
}
export const REASONS = ["off", "challenge", "key", "plan", "credits", "busy"];
const PRO_HOST = "https://api.blockscout.com";
const KEY = /^proapi_[\w-]{8,200}$/;

// Credits per call (docs.blockscout.com/rate-limits, read 2026-12-23). Any other route costs 20.
const COSTS = [
  [/\/search\/quick/, 25],
  [/\/transactions\/0x[\da-f]{64}\/(?:logs|token-transfers|state-changes)/i, 30],
  [/\/api\/v2\/tokens(?:\?|$)/, 30],
  [/\/tokens\/0x[\da-f]{40}\/transfers/i, 30],
  [/\/addresses\/0x[\da-f]{40}\/(?:token-transfers|logs)/i, 30],
  [/\/internal-transactions/, 40],
  [/\/smart-contracts\/verification\/config/, 40],
  [/\/transactions\/0x[\da-f]{64}\/(?:summary|raw-trace)/i, 50],
  [/coin-balance-history/, 50],
  [/\/advanced-filters/, 50],
];
export const indexCost = url => COSTS.find(([pattern]) => pattern.test(url))?.[1] ?? 20;

const nextUtcMidnight = at => { const day = new Date(at); return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * @param {object} options
 * @param {number} options.chainId
 * @param {string} options.instanceApi  the instance address of `/api/v2`, e.g. https://explorer.inkonchain.com/api/v2
 * @param {Record<string,string|undefined>} [options.env]
 *   BLOCKSCOUT_API_KEY       the key itself (wins over the file)
 *   BLOCKSCOUT_API_KEY_FILE  a file holding the key; default ~/.config/ink-explorer/blockscout-api-key.
 *                            The file is read again when it changes: no restart is needed.
 *   BLOCKSCOUT_RPS           calls per second sent to the keyed API (default 4; the free plan allows 5)
 *   BLOCKSCOUT_RESERVE       credits kept for answers only the index can give (default 60000)
 *   INK_INDEX=off            never ask the index (tests, and rehearsing an outage)
 */
export function createIndexSource({ chainId, instanceApi, env = process.env, now = Date.now, read = file => readFileSync(file, "utf8"), watch = true, wait = sleep, log = console.warn }) {
  const instance = instanceApi.replace(/\/$/, "");
  const legacy = instance.replace(/\/api\/v2$/, "/api");
  const pro = `${PRO_HOST}/${chainId}/api/v2`, proLegacy = `${PRO_HOST}/${chainId}/api`;
  const keyFile = env.BLOCKSCOUT_API_KEY_FILE || path.join(homedir(), ".config", "ink-explorer", "blockscout-api-key");
  const rps = Math.max(1, Math.min(50, Number(env.BLOCKSCOUT_RPS) || 4));
  const reserve = Number.isFinite(Number(env.BLOCKSCOUT_RESERVE)) && env.BLOCKSCOUT_RESERVE !== undefined && env.BLOCKSCOUT_RESERVE !== "" ? Math.max(0, Number(env.BLOCKSCOUT_RESERVE)) : 60000;
  const off = env.INK_INDEX === "off";
  let key = "", closedUntil = 0, reason = null, since = null, lastProbe = 0;
  let credits = null, creditsAt = null, answeredAt = null, nextSlot = 0;

  function loadKey() {
    let value = (env.BLOCKSCOUT_API_KEY || "").trim();
    if (!value) { try { value = read(keyFile).trim(); } catch { value = ""; } }
    if (value && !KEY.test(value)) { log("Blockscout API key ignored: it must look like proapi_…"); value = ""; }
    if (value !== key) {
      key = value;
      // A new key is a new account: forget what the previous one was refused.
      closedUntil = 0; reason = null; since = null; credits = null; creditsAt = null;
    }
  }
  loadKey();
  const watching = watch && !env.BLOCKSCOUT_API_KEY;
  if (watching) watchFile(keyFile, { interval: 15000, persistent: false }, loadKey);

  const owns = url => typeof url === "string" && (url === instance || url.startsWith(`${instance}/`) || url.startsWith(`${instance}?`) || url === legacy || url.startsWith(`${legacy}?`));
  /** The address really asked: the keyed API when a key is set, the instance otherwise. */
  const route = url => {
    if (!key || !owns(url)) return url;
    return url.startsWith(instance) ? pro + url.slice(instance.length) : proLegacy + url.slice(legacy.length);
  };
  const headers = url => key && owns(url) ? { authorization: `Bearer ${key}` } : {};
  const close = (why, ms) => { if (reason !== why) since = now(); reason = why; closedUntil = Math.max(closedUntil, now() + ms); };
  const state = () => off ? "off" : now() < closedUntil ? "closed" : answeredAt === null ? "unknown" : "open";

  /**
   * May this address be asked now? `optional` marks a call whose answer the node can also give: it is
   * refused first when credits run low, so that the rest stays for what only the index knows.
   */
  function usable(url, { optional = false } = {}) {
    if (!owns(url)) return true;
    if (off) return false;
    const at = now();
    if (at < closedUntil) return false;
    if (key && credits !== null && at < nextUtcMidnight(creditsAt)) {
      if (credits < indexCost(url)) return false;
      if (optional && credits < reserve) return false;
    }
    return true;
  }

  /** Waits for a sending slot, or refuses. One probe a minute still goes out while the index is closed. */
  async function admit(url, { optional = false } = {}) {
    if (!owns(url)) return;
    if (off) throw new IndexUnavailableError("off");
    const at = now();
    if (at < closedUntil) {
      if (reason === "credits" || at - lastProbe < 60000) throw new IndexUnavailableError(reason);
      lastProbe = at;
    } else if (!usable(url, { optional })) throw new IndexUnavailableError("credits");
    if (!key) return;
    const slot = Math.max(at, nextSlot);
    if (slot - at > 2500) throw new IndexUnavailableError("busy");
    nextSlot = slot + 1000 / rps;
    if (slot > at) await wait(slot - at);
  }

  /** Reads what a response says about the source itself. Call it for every response of an owned address. */
  function observe(url, response) {
    if (!owns(url)) return;
    const status = response.status, at = now();
    const remaining = Number(response.headers.get("x-credits-remaining"));
    if (response.headers.get("x-credits-remaining") !== null && Number.isFinite(remaining) && remaining >= 0) { credits = remaining; creditsAt = at; }
    if (status === 403 && (response.headers.get("cf-mitigated") || /text\/html/i.test(response.headers.get("content-type") || ""))) return close("challenge", 5 * 60000);
    if (status === 401) return close("key", 10 * 60000);
    if (status === 402) return close(key ? "plan" : "key", 10 * 60000);
    // A plain 429 is a pace problem: the caller retries after the pause the response names.
    if (status === 429) { if (key && credits !== null && credits < 20) close("credits", nextUtcMidnight(at) - at); return; }
    if (status < 500) { answeredAt = at; closedUntil = 0; reason = null; since = null; }
    if (key && credits !== null && credits < 20) close("credits", nextUtcMidnight(at) - at);
  }

  /** Public facts about the source. Never holds the key. */
  const status = () => ({
    mode: key ? "keyed" : "instance",
    state: state(),
    reason: off ? "off" : now() < closedUntil ? reason : null,
    since: off || now() >= closedUntil || since === null ? null : new Date(since).toISOString(),
    credits: key && credits !== null ? { remaining: credits, observedAt: new Date(creditsAt).toISOString() } : null,
  });

  /** fetch() for modules that call the index themselves. Throws IndexUnavailableError instead of asking in vain. */
  async function indexFetch(url, init = {}, options = {}) {
    await admit(url, options);
    const response = await fetch(route(url), { ...init, headers: { accept: "application/json", "user-agent": USER_AGENT, ...init.headers, ...headers(url) } });
    observe(url, response);
    if (owns(url) && state() !== "open" && !response.ok) { await response.body?.cancel(); throw new IndexUnavailableError(reason || "challenge"); }
    return response;
  }

  return { owns, route, headers, usable, admit, observe, status, fetch: indexFetch, legacyApi: legacy,
    unavailable: () => new IndexUnavailableError(off ? "off" : reason || "challenge"),
    closed: () => off || now() < closedUntil,
    stop: () => { if (watching) unwatchFile(keyFile, loadKey); } };
}

export const USER_AGENT = "InkExplorer/1.0 (+https://inkexplorer.xyz)";
