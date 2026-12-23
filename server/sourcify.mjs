// Sourcify (https://sourcify.dev), the public repository of verified contract sources: read without a
// key, for both Ink networks. API documentation: https://docs.sourcify.dev (v2, read 2026-12-23).
//
// Its rules for programs are followed here: a contract is read when a visitor opens it, never in
// bulk; only the needed fields are asked; answers are kept; requests carry our name; and after a 429
// or a 5xx nothing is asked before the pause it names.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { USER_AGENT } from "./index-source.mjs";

const API = "https://sourcify.dev/server/v2";
const ADDRESS = /^0x[\da-f]{40}$/i;
const MATCH_ID = /^\d{1,20}$/;
const JOB_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const MATCHES = new Set(["match", "exact_match"]);
const DAY = 24 * 60 * 60 * 1000;
const RECORD_FIELDS = "matchId,verifiedAt,abi,sources,compilation,creationBytecode.onchainBytecode,creationBytecode.transformationValues,runtimeBytecode.transformationValues";
const SUMMARY_FIELDS = "matchId,verifiedAt,compilation.name,compilation.language,compilation.compilerVersion,compilation.compilerSettings,creationBytecode.transformationValues";

/** Sourcify could not be asked, or did not answer: nothing is known about the contract. */
export class SourcifyUnavailableError extends Error {
  constructor(cause) { super("verifiedSourceUnavailable"); this.name = "SourcifyUnavailableError"; this.cause = cause; }
}
/** Sourcify refused what a visitor submitted. `code` is Sourcify's own word for the reason. */
export class SourcifyRefusal extends Error {
  constructor(status, code, message) { super(message); this.name = "SourcifyRefusal"; this.status = status; this.code = code; }
}

// Contracts Sourcify said it does not know, by "chain:address". Shared by the pages and the
// verification form, so that a contract just verified is not still called unknown.
const unknown = new Map();
const unknownKey = (chainId, address) => `${chainId}:${address.toLowerCase()}`;
export const forgetUnknown = (chainId, address) => { unknown.delete(unknownKey(chainId, address)); };

const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
const hex = value => typeof value === "string" && /^0x(?:[\da-f]{2})*$/i.test(value) ? value : null;
const remember = (map, key, value, limit) => { map.delete(key); map.set(key, value); if (map.size > limit) map.delete(map.keys().next().value); };

async function boundedJson(response, limit) {
  if (Number(response.headers.get("content-length")) > limit) { await response.body?.cancel(); throw new Error("Sourcify answer too large"); }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > limit) throw new Error("Sourcify answer too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * @param {object} options
 * @param {number} options.chainId
 * @param {string} [options.directory]  where verified contracts are kept; without it nothing is stored
 * @param {number} [options.maxStored]  bytes kept in that directory, the least recently read go first
 * @param {number} [options.allowance]  requests a minute, all visitors together
 */
export function createSourcify({ chainId, directory, fetcher = (...args) => fetch(...args), now = Date.now, allowance = 120, maxStored = 256 * 1024 * 1024, maxAnswer = 8 * 1024 * 1024, timeoutMs = 12000 }) {
  const inflight = new Map(), summaries = new Map();
  let minute = 0, spent = 0, pausedUntil = 0, failures = 0, stored = null;

  async function request(route, { signal, init = {}, limit = maxAnswer } = {}) {
    const at = now(), current = Math.floor(at / 60000);
    if (current !== minute) { minute = current; spent = 0; }
    if (at < pausedUntil || spent >= allowance) throw new SourcifyUnavailableError();
    spent++;
    const deadline = AbortSignal.timeout(timeoutMs);
    let response, body;
    try {
      response = await fetcher(API + route, { redirect: "error", ...init, headers: { accept: "application/json", "user-agent": USER_AGENT, ...init.headers },
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
      if (response.status === 429 || response.status >= 500) {
        const named = Number(response.headers.get("retry-after")) * 1000;
        pausedUntil = at + Math.min(10 * 60000, Math.max(Number.isFinite(named) ? named : 0, 5000 * 2 ** Math.min(failures++, 6)));
        await response.body?.cancel();
        throw new Error(`Sourcify returned ${response.status}`);
      }
      body = await boundedJson(response, limit);
    } catch (error) { throw new SourcifyUnavailableError(error); }
    failures = 0;
    return { status: response.status, body };
  }

  // The same contract opened by several visitors at once is one request.
  async function shared(key, load) {
    if (inflight.has(key)) return inflight.get(key);
    const job = load();
    inflight.set(key, job);
    try { return await job; } finally { inflight.delete(key); }
  }

  const sameContract = (body, address) => String(body?.chainId) === String(chainId) && typeof body?.address === "string" && body.address.toLowerCase() === address.toLowerCase();
  // `null`: Sourcify has no match for this address. Anything malformed is an outage, not an answer.
  function answered({ status, body }, address) {
    if ((status === 200 || status === 404) && sameContract(body, address)) {
      if (body.match === null) return null;
      if (status === 200 && MATCHES.has(body.match)) return body;
    }
    throw new SourcifyUnavailableError(new Error(`Unexpected Sourcify answer (${status})`));
  }
  const identity = body => ({ matchId: MATCH_ID.test(body.matchId) ? String(body.matchId) : null, match: body.match,
    creationMatch: MATCHES.has(body.creationMatch) ? body.creationMatch : null, runtimeMatch: MATCHES.has(body.runtimeMatch) ? body.runtimeMatch : null,
    verifiedAt: Number.isFinite(Date.parse(body.verifiedAt)) ? body.verifiedAt : null });
  const build = body => ({ name: text(body.compilation?.name, 250), language: text(body.compilation?.language, 40), compilerVersion: text(body.compilation?.compilerVersion, 128),
    settings: object(body.compilation?.compilerSettings) ? body.compilation.compilerSettings : null });
  const constructorArguments = body => hex(body.creationBytecode?.transformationValues?.constructorArguments);

  function readRecord(body) {
    if (!object(body.sources)) throw new SourcifyUnavailableError(new Error("Sourcify sources missing"));
    const sources = Object.entries(body.sources).map(([file, source]) => ({ file, content: source?.content }));
    if (!sources.length || sources.some(source => !source.file || typeof source.content !== "string")) throw new SourcifyUnavailableError(new Error("Malformed Sourcify sources"));
    const libraries = body.runtimeBytecode?.transformationValues?.libraries ?? body.creationBytecode?.transformationValues?.libraries;
    return { ...identity(body), ...build(body), qualifiedName: text(body.compilation?.fullyQualifiedName, 1000), sources,
      abi: Array.isArray(body.abi) && body.abi.every(object) ? body.abi : null,
      constructorArguments: constructorArguments(body), creationBytecode: hex(body.creationBytecode?.onchainBytecode),
      libraries: object(libraries) ? Object.entries(libraries).filter(([, address]) => ADDRESS.test(address)).map(([name, address]) => ({ name, address })) : [] };
  }

  const file = address => path.join(directory, `${chainId}-${address.toLowerCase()}.json`);
  async function load(address) {
    if (!directory) return null;
    try {
      const entry = JSON.parse(await readFile(file(address), "utf8"));
      return entry?.schema === 1 && Number.isFinite(entry.checkedAt) && entry.checkedAt <= now() && MATCHES.has(entry.record?.match) && Array.isArray(entry.record.sources) ? entry : null;
    } catch { return null; }
  }
  async function store(address, record) {
    if (!directory) return;
    try {
      const body = JSON.stringify({ schema: 1, checkedAt: now(), record });
      await mkdir(directory, { recursive: true });
      const temporary = path.join(directory, `.${createHash("sha256").update(address).digest("hex").slice(0, 16)}-${randomUUID()}.tmp`);
      await writeFile(temporary, body);
      await rename(temporary, file(address));
      stored = stored === null ? Infinity : stored + Buffer.byteLength(body);
      if (stored > maxStored) await prune();
    } catch { /* a full disk only costs another read later */ }
  }
  async function prune() {
    const files = [];
    for (const name of await readdir(directory)) {
      const target = path.join(directory, name);
      try {
        const info = await stat(target);
        // A temporary file this old was left by a stopped process.
        if (name.endsWith(".tmp")) { if (Date.now() - info.mtimeMs > 60000) await unlink(target); }
        else files.push({ target, size: info.size, at: info.mtimeMs });
      } catch { /* another process may have removed it */ }
    }
    files.sort((a, b) => a.at - b.at);
    stored = files.reduce((sum, item) => sum + item.size, 0);
    for (const item of files) {
      if (stored <= maxStored) break;
      await unlink(item.target).catch(() => {});
      stored -= item.size;
    }
  }

  const isUnknown = address => (unknown.get(unknownKey(chainId, address)) || 0) > now();
  const noteUnknown = address => remember(unknown, unknownKey(chainId, address), now() + 2 * 60000, 5000);

  /** The newest verified contracts, or those older than `after` (a match id). */
  async function list({ after, limit, signal }) {
    const { status, body } = await request(`/contracts/${chainId}?limit=${limit}${after ? `&afterMatchId=${after}` : ""}`, { signal, limit: 1024 * 1024 });
    if (status !== 200 || !Array.isArray(body?.results)) throw new SourcifyUnavailableError(new Error(`Unexpected Sourcify list (${status})`));
    return body.results.map(item => {
      if (!ADDRESS.test(item?.address) || String(item.chainId) !== String(chainId) || !MATCHES.has(item.match) || !MATCH_ID.test(item.matchId)) throw new SourcifyUnavailableError(new Error("Malformed Sourcify list"));
      return { address: item.address, ...identity(item) };
    });
  }

  /** Everything the contract page shows, or null when Sourcify does not know the contract. */
  const contract = (address, signal) => shared(`contract:${address.toLowerCase()}`, async () => {
    const kept = await load(address);
    if (kept && now() - kept.checkedAt < DAY) { await utimes(file(address), new Date(), new Date()).catch(() => {}); return kept.record; }
    if (isUnknown(address)) return null;
    try {
      // Verified code does not change, but a match can be improved or withdrawn: a small question once a day.
      if (kept?.record.matchId) {
        const current = answered(await request(`/contract/${chainId}/${address}?fields=matchId`, { signal, limit: 65536 }), address);
        if (current && String(current.matchId) === kept.record.matchId && current.match === kept.record.match) { await store(address, kept.record); return kept.record; }
        if (!current) { await unlink(file(address)).catch(() => {}); noteUnknown(address); return null; }
      }
      const body = answered(await request(`/contract/${chainId}/${address}?fields=${RECORD_FIELDS}`, { signal }), address);
      if (!body) { noteUnknown(address); return null; }
      const record = readRecord(body);
      await store(address, record);
      return record;
    } catch (error) {
      if (kept) return kept.record;
      throw error;
    }
  });

  /** Name, language and compiler only: what a list row or a proxy's target needs. */
  const summary = (address, signal, matchId) => shared(`summary:${address.toLowerCase()}`, async () => {
    const known = summaries.get(address.toLowerCase());
    if (known && (matchId ? known.value.matchId === matchId : now() - known.at < DAY)) return known.value;
    if (!matchId && isUnknown(address)) return null;
    const body = answered(await request(`/contract/${chainId}/${address}?fields=${SUMMARY_FIELDS}`, { signal, limit: 2 * 1024 * 1024 }), address);
    if (!body) { noteUnknown(address); return null; }
    const settings = build(body).settings;
    // The remappings and output lists of a build can be long; a row only reads the optimizer.
    const value = { ...identity(body), ...build(body), settings: settings && { optimizer: settings.optimizer, optimize: settings.optimize },
      // Known only when Sourcify could compare the creation code.
      hasConstructorArguments: MATCHES.has(body.creationMatch) ? Boolean(constructorArguments(body)) : null };
    remember(summaries, address.toLowerCase(), { at: now(), value }, 5000);
    return value;
  });

  async function submit(route, payload, signal) {
    const { status, body } = await request(route, { signal, limit: 65536, init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } });
    if (status === 202 && JOB_ID.test(body?.verificationId)) return body.verificationId;
    if (status >= 400) throw new SourcifyRefusal(status, text(body?.customCode, 80), text(body?.message, 2000) || `Sourcify returned ${status}`);
    throw new SourcifyUnavailableError(new Error(`Unexpected Sourcify answer (${status})`));
  }

  return {
    list, contract, summary,
    /** Sends a verification; answers Sourcify's job id. */
    verifyStandardJson: (address, payload, signal) => submit(`/verify/${chainId}/${address}`, payload, signal),
    verifyMetadata: (address, payload, signal) => submit(`/verify/metadata/${chainId}/${address}`, payload, signal),
    /** `{ done, match, code, message }` of a verification job. */
    async job(id, signal) {
      const { status, body } = await request(`/verify/${id}`, { signal, limit: 4 * 1024 * 1024 });
      if (status !== 200 || typeof body?.isJobCompleted !== "boolean") throw new SourcifyUnavailableError(new Error(`Unexpected Sourcify job (${status})`));
      return { done: body.isJobCompleted, match: MATCHES.has(body.contract?.match) ? body.contract.match : null, code: text(body.error?.customCode, 80), message: text(body.error?.message, 2000) };
    },
  };
}
