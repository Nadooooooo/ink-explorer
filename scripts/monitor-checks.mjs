// What the production monitor and the post-deployment gate require of the API. Every rule takes a
// parsed answer and returns the facts worth logging, or throws with those facts attached.

/** The statistics service recomputes its totals every two hours, on both networks (61 refreshes out of
 *  61 between 2026-12-18 and 2026-12-23). A total is late when it missed a whole refresh. One hour of
 *  grace covers a slow computation; a shorter limit fails between two normal refreshes. */
export const AGGREGATE_PERIOD_SECONDS = 2 * 60 * 60;
export const AGGREGATE_LIMIT_SECONDS = AGGREGATE_PERIOD_SECONDS + 60 * 60;
const ACTIVITY_LIMIT_MS = 15 * 60_000;
export const indexReasons = ["off", "challenge", "key", "plan", "credits", "busy"];
const indexStates = ["open", "closed", "off", "unknown"];

function verdict(details, passed, message) {
  if (!passed) throw Object.assign(new Error(message), { details });
  return details;
}
const whole = value => /^\d+$/.test(String(value ?? "")) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
const recent = (value, now) => Number.isFinite(Date.parse(value)) && Math.abs(now - Date.parse(value)) <= ACTIVITY_LIMIT_MS;

export function checkNetwork(data, { chainId }) {
  const details = { chainId: data.chainId, online: data.online, synced: data.synced, stale: data.stale, head: data.head, derivationSynced: data.derivation?.synced };
  return verdict(details, data.chainId === chainId && data.online && data.synced && !data.stale && data.derivation?.online && data.derivation?.synced, "Chain health degraded");
}

export function checkLive(data, { chainId, now = Date.now() }) {
  const usage = data.utilization, details = { chainId: data.network?.chainId, head: data.block?.height, utilizationHead: usage?.toBlock, sampledAt: usage?.sampledAt };
  return verdict(details, data.network?.chainId === chainId && Number.isSafeInteger(usage?.toBlock) && usage.toBlock === data.block?.height && usage.blocks === 30
    && Math.abs(now - Date.parse(usage.sampledAt)) <= 120_000 && Number.isFinite(usage.percentage) && usage.percentage >= 0 && usage.percentage <= 100, "Live snapshot stale or inconsistent");
}

/** The latest blocks or transactions. Our node knows them, so a closed index excuses nothing here. */
export function checkActivity(data, { now = Date.now() } = {}) {
  const first = data.items?.[0], details = { count: data.items?.length, height: first?.height ?? first?.block_number, latestAt: first?.timestamp, source: first?._ink_source ?? "index" };
  return verdict(details, details.count > 0 && recent(first?.timestamp, now), "Recent activity stale or invalid");
}

export function checkOverview(data, { chainId, now = Date.now() }) {
  const blocks = Array.isArray(data.blocks) ? data.blocks : [], transactions = Array.isArray(data.transactions) ? data.transactions : [];
  const details = { chainId: data.network?.chainId, blocks: blocks.length, transactions: transactions.length, latestAt: blocks[0]?.timestamp };
  return verdict(details, details.chainId === chainId && blocks.length > 0 && transactions.length > 0 && recent(blocks[0].timestamp, now), "Overview stale or incomplete");
}

/** A total of blocks is compared with the head of our own node, which answers whether or not the index does. */
function checkTotal(total, blockTime, head) {
  const details = { aggregateHeight: whole(total), head: head ?? null, lagSeconds: null };
  if (details.aggregateHeight === null || !Number.isSafeInteger(head) || !(blockTime > 0)) return verdict(details, false, "Block total or node head unavailable");
  const lagBlocks = head - details.aggregateHeight;
  details.lagSeconds = Math.round(lagBlocks * blockTime);
  return verdict(details, lagBlocks >= -60 && details.lagSeconds <= AGGREGATE_LIMIT_SECONDS, "Block statistics missed a refresh or run ahead of our node");
}
export function checkCounters(data, { head }) {
  const counters = Array.isArray(data.counters) ? data.counters : [], value = id => counters.find(row => row.id === id)?.value;
  const valid = ["totalBlocks", "newTxns24h", "totalAccounts"].every(id => /^\d+(?:\.\d+)?$/.test(String(value(id))));
  if (!valid) return verdict({ count: counters.length }, false, "Statistics unavailable or invalid");
  return { count: counters.length, ...checkTotal(value("totalBlocks"), Number(value("averageBlockTime")), head) };
}
export const checkStats = (data, { head }) => checkTotal(data.total_blocks, Number(data.average_block_time) / 1000, head);

export function checkPools(data, { chainId }) {
  const details = { count: data.items?.length };
  return verdict(details, Array.isArray(data.items) && (chainId !== 57073 || data.items.length > 0), "Pool catalogue unavailable or invalid");
}

/** The state of the index is a fact to report, not a failure: only an unreadable state is one. */
export function checkSources(data) {
  const { state, reason = null, since = null, mode = null, credits = null } = data.index ?? {};
  const details = { state, reason, since, mode, credits: credits?.remaining ?? null };
  return verdict(details, indexStates.includes(state) && (reason === null || indexReasons.includes(reason)) && typeof data.node?.online === "boolean", "Source status invalid");
}

/** An answer only the index knows: its records, or the plain refusal that names the closure. */
export function checkIndexOnly({ status, retryAfter, data }, state) {
  const details = { status, state };
  if (status === 200) return verdict({ ...details, count: data?.items?.length }, Array.isArray(data?.items), "Index answer invalid");
  return verdict({ ...details, reason: data?.reason }, status === 503 && data?.error === "indexUnavailable" && indexReasons.includes(data.reason) && retryAfter === null && state !== "open", "Index-only route failed without naming a closed index");
}

/**
 * Follows a closure from one round to the next. The API forgets when it began if it restarts, and
 * answers "unknown" until it asks the index again: neither is a reopening.
 */
export function followClosure(current, previous, now = new Date().toISOString()) {
  if (!current) return previous ?? null;
  const { state, reason, since } = current, wasClosed = previous?.state === "closed" || previous?.state === "off";
  if (state === "unknown" && wasClosed) return previous;
  if (state !== "closed" && state !== "off") return { state, reason: null, since: null, confirmedAt: now };
  const began = [since, wasClosed ? previous.since : null].filter(value => Number.isFinite(Date.parse(value))).sort()[0] ?? now;
  return { state, reason, since: began, confirmedAt: now };
}
