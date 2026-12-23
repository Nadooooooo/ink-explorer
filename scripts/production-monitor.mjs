import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkActivity, checkCounters, checkLive, checkNetwork, checkOverview, checkPools, checkSources, checkStats, followClosure } from "./monitor-checks.mjs";

const origin = process.env.MONITOR_ORIGIN || "https://inkexplorer.xyz";
const apiOrigin = process.env.MONITOR_API_ORIGIN || origin;
const directory = path.resolve("data/production-monitor");
await mkdir(directory, { recursive: true });
let previous;
try { previous = JSON.parse(await readFile(path.join(directory, "status.json"), "utf8")); } catch { /* first observation */ }

const networks = [["mainnet", "", 57073], ["sepolia", "/testnet", 763373]];
const core = ["page", "network", "live"];
// In this order: the totals are compared with the head that the network check has just read.
const suite = [
  ["network", "network", checkNetwork],
  ["live/snapshot", "live", checkLive],
  ["sources", "sources", checkSources],
  ["overview", "overview", checkOverview],
  ["explorer/blocks", "blocks", checkActivity],
  ["explorer/transactions", "transactions", checkActivity],
  ["explorer/stats", "stats", checkStats],
  ["stats/counters", "counters", checkCounters],
  ["contract-info/pools", "pools", checkPools],
];

async function ask(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: "error", headers: { "user-agent": "InkExplorer-Health/1.0" } });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
  return response;
}

export async function sample() {
  const checks = [], index = {};
  const check = async (route, type, verify) => {
    const start = Date.now();
    try {
      const details = await verify();
      checks.push({ route, type, passed: true, milliseconds: Date.now() - start, ...details });
      return details;
    } catch (error) { checks.push({ route, type, passed: false, milliseconds: Date.now() - start, ...error.details, error: error.message }); }
  };
  await check("/", "page", async () => {
    const html = await (await ask(`${origin}/`)).text();
    if (!html.includes(`<link rel="canonical" href="${origin}/"`) || !html.includes("Ink Explorer")) throw new Error("Public page or canonical mismatch");
  });
  for (const [name, prefix, chainId] of networks) {
    let head;
    for (const [suffix, type, verify] of suite) {
      const route = `${prefix}/api/${suffix}`;
      const details = await check(route, type, async () => {
        // Keep public page and network checks at the edge. Validate the larger
        // data suite at the origin rather than spending Workers quota on probes.
        const response = await ask((type === "network" ? origin : apiOrigin) + route);
        const freshness = response.headers.get("x-ink-data-status");
        const facts = verify(await response.json(), { chainId, head });
        if (freshness && freshness !== "fresh") throw Object.assign(new Error(`Data source ${freshness}`), { details: { ...facts, freshness } });
        return freshness ? { ...facts, freshness } : facts;
      });
      if (type === "network") head = details?.head;
      if (type === "sources") index[name] = followClosure(details, previous?.index?.[name]);
    }
  }
  const passed = types => checks.filter(entry => types(entry.type)).every(entry => entry.passed);
  const healthy = checks.every(entry => entry.passed);
  // A closed index is a state of its own: what our node answers is judged without it.
  const status = { checkedAt: new Date().toISOString(), origin, healthy, coreHealthy: passed(type => core.includes(type)), dataHealthy: passed(type => !core.includes(type)),
    index, checks, consecutiveFailures: healthy ? 0 : (previous?.consecutiveFailures || 0) + 1 };
  const temporary = path.join(directory, "status.tmp");
  await writeFile(temporary, JSON.stringify(status, null, 2));
  await rename(temporary, path.join(directory, "status.json"));
  console[status.healthy ? "log" : "error"](JSON.stringify(status));
  for (const [name, now] of Object.entries(index)) {
    const before = previous?.index?.[name];
    if (now && now.state !== before?.state && (before || now.state !== "unknown"))
      console.log(`Index ${name}: ${now.state}${now.reason ? ` (${now.reason})` : ""}${now.since ? ` since ${now.since}` : ""}`);
  }
  previous = status;
  return status;
}

await sample();
if (!process.argv.includes("--once")) {
  // Schedule after completion: a slow origin cannot overlap monitoring rounds.
  const next = () => setTimeout(async () => {
    try { await sample(); } catch (error) { console.error(error.message); }
    next();
  }, 5 * 60 * 1000);
  next();
}
