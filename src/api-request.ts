// Bound the entire response, including its body. A reachable server can send
// headers and then stop, so a fetch-only deadline is not sufficient.
export const REQUEST_TIMEOUT = 20_000;
export const FILTER_TIMEOUT = 75_000;
export const explorerRequestTimeout = (path: string) => /^\/explorer\/advanced-filters(?:\?|$)/.test(path) ? FILTER_TIMEOUT : REQUEST_TIMEOUT;

type DataFreshness = { fetchedAt: string; resources: number } | null;
const freshnessListeners = new Set<() => void>();
const staleResources = new Map<string, string>();
const resourceRequests = new Map<string, number>();
let freshnessSnapshot: DataFreshness = null;
let requestSequence = 0;
let pageGeneration = 0;
// A page may have several polling components. Share the server's cooldown so
// their timers cannot hammer a throttled API. Keep service errors per resource.
const cooldowns = new Map<string, number>();
// What the refused request said. A second look during the pause repeats it, not a vaguer message.
const refusals = new Map<string, string>();
function requestScope(url: string) {
  const parsed = new URL(url, typeof location === "undefined" ? "http://localhost" : location.href);
  return parsed.origin + (parsed.pathname.startsWith("/testnet/api/") ? "/testnet/api/" : "/api/");
}
function cooldownDuration(header: string | null) {
  if (!header) return 60000;
  const seconds = Number(header);
  const duration = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(duration) ? Math.max(1000, Math.min(duration, 86400000)) : 60000;
}

// Why the API could not ask its index (server/index-source.mjs). The page keeps one answer for all its
// sections: components receive an error as text only, and the reason is the same for the whole site.
export type IndexReason = "off" | "challenge" | "key" | "plan" | "credits" | "busy";
export type IndexRefusal = { reason: IndexReason | null; sources: string; at: number };
const indexReasons = new Set<unknown>(["off", "challenge", "key", "plan", "credits", "busy"]);
const refusalListeners = new Set<() => void>();
let indexRefusal: IndexRefusal | null = null;
export const getIndexRefusal = () => indexRefusal;
export function subscribeIndexRefusal(listener: () => void) {
  refusalListeners.add(listener);
  return () => { refusalListeners.delete(listener); };
}
function noteIndexRefusal(url: string, value: unknown) {
  const reason = indexReasons.has(value) ? value as IndexReason : null;
  indexRefusal = { reason, sources: `${requestScope(url)}sources`, at: Date.now() };
  refusalListeners.forEach(listener => listener());
  return reason;
}

// What the index says to this server ("Upstream returned 500") means nothing to
// a reader. A missing record is a fact of its own, not an outage.
function errorText(text: unknown, readOnly: boolean, status: number) {
  if (readOnly && (status === 404 || text === "Upstream returned 404")) return "recordNotFound";
  return typeof text === "string" && !/^(?:Upstream returned \d+|This operation was aborted|fetch failed)$/.test(text) ? text : "Data source unavailable";
}

// A deliberate retry may wait for the server's cooldown instead of failing
// immediately. Navigation and page suspension must cancel that wait as well.
export async function waitForRequestRetry(url: string, signal?: AbortSignal): Promise<void> {
  const scope = requestScope(url);
  while (true) {
    signal?.throwIfAborted();
    const delay = Math.max(cooldowns.get(scope) || 0, cooldowns.get(url) || 0) - Date.now();
    if (delay <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const finish = () => { signal?.removeEventListener('abort', cancel); resolve(); };
      const cancel = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); reject(signal?.reason); };
      const timer = setTimeout(finish, delay);
      signal?.addEventListener('abort', cancel, {once: true});
    });
  }
}

export const getDataFreshness = () => freshnessSnapshot;
export function subscribeDataFreshness(listener: () => void) {
  freshnessListeners.add(listener);
  return () => { freshnessListeners.delete(listener); };
}

function publishFreshness() {
  const fetchedAt = [...staleResources.values()].sort()[0];
  if (freshnessSnapshot?.fetchedAt === fetchedAt && freshnessSnapshot?.resources === staleResources.size) return;
  if (!fetchedAt && !freshnessSnapshot) return;
  freshnessSnapshot = fetchedAt ? { fetchedAt, resources: staleResources.size } : null;
  freshnessListeners.forEach(listener => listener());
}

export function resetDataFreshness() {
  pageGeneration++;
  staleResources.clear();
  resourceRequests.clear();
  publishFreshness();
}

export async function requestJson<T = any>(
  url: string,
  init: RequestInit = {},
  timeout = REQUEST_TIMEOUT,
  responseKind: "object" | "count" = "object",
  inspectResponse?: (value: T, status: number, headers: Headers) => void,
): Promise<T> {
  if (init.signal?.aborted) throw init.signal.reason;
  const readOnly = ["GET", "HEAD"].includes((init.method || "GET").toUpperCase());
  const scope = requestScope(url);
  const now = Date.now();
  for (const [key, until] of cooldowns) if (until <= now) { cooldowns.delete(key); refusals.delete(key); }
  if (readOnly && ((cooldowns.get(scope) || 0) > now || (cooldowns.get(url) || 0) > now)) throw new Error(refusals.get(url) || "Data source unavailable");
  const sequence = ++requestSequence;
  const generation = pageGeneration;
  resourceRequests.set(url, sequence);
  const controller = new AbortController();
  const cancel = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) cancel();
  else init.signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException("requestTimeout", "TimeoutError")), timeout);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    // A 503 without Retry-After asks for no pause: "Retry" must reach the server at once, as after a 502.
    const pause = response.headers.get("retry-after");
    if (readOnly && (response.status === 429 || response.status === 503 && pause)) {
      const key = response.status === 429 ? scope : url;
      cooldowns.set(key, Math.max(cooldowns.get(key) || 0, Date.now() + cooldownDuration(pause)));
    }
    let value;
    try {
      value = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw new Error(response.ok ? "invalidApiResponse" : "Data source unavailable");
    }
    if (!response.ok) {
      const problem = new Error(errorText(value?.error, readOnly, response.status));
      if (problem.message === "indexUnavailable") {
        // A full queue passes by itself. A closed index does not: see waitForIndex() in recovery.ts.
        const reason = noteIndexRefusal(url, value?.reason);
        throw Object.assign(problem, { passing: reason === "busy" ? true : "index", reason });
      }
      if (problem.message === "nodeUnavailable" && cooldowns.has(url)) refusals.set(url, problem.message);
      throw Object.assign(problem, { passing: problem.message !== "recordNotFound" && (response.status === 429 || response.status >= 500) },
        Number.isFinite(value?.retryAfter) ? { retryAfter: value.retryAfter } : {});
    }
    if (responseKind === "count") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("invalidApiResponse");
    } else if (value !== null && typeof value !== "object") throw new Error("invalidApiResponse");
    inspectResponse?.(value, response.status, response.headers);
    if (!controller.signal.aborted && generation === pageGeneration && resourceRequests.get(url) === sequence) {
      const status = response.headers.get("x-ink-data-status");
      const fetchedAt = response.headers.get("x-ink-data-fetched-at");
      if (status === "stale" && fetchedAt && Number.isFinite(Date.parse(fetchedAt))) {
        staleResources.set(url, new Date(fetchedAt).toISOString());
      } else if (status === "fresh") staleResources.delete(url);
      publishFreshness();
    }
    return value;
  } catch (error) {
    // Cancellation belongs to the calling component; it must not become a
    // user-facing connection error after navigation.
    if (init.signal?.aborted) throw init.signal.reason;
    if (controller.signal.aborted) throw new Error("requestTimeout");
    if (error instanceof TypeError) throw new Error("apiConnectionFailed");
    throw error;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", cancel);
    if (generation === pageGeneration && resourceRequests.get(url) === sequence) resourceRequests.delete(url);
  }
}
