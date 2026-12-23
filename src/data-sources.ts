// What the API says about its own sources (`/api/sources`): the index and our node. A small local
// answer that costs no index credit, shared by every part of the page that needs it.
import { useEffect, useSyncExternalStore } from "react";
import { getIndexRefusal, requestJson, subscribeIndexRefusal } from "./api-request.ts";

export type IndexState = "open" | "closed" | "off" | "unknown";
export type DataSources = { index: { state: IndexState; reason: string | null; since: string | null }; node: { synced: boolean } };
const states = new Set<unknown>(["open", "closed", "off", "unknown"]);
const listeners = new Set<() => void>();
let snapshot: DataSources | null = null, readAt = -Infinity, reading: Promise<DataSources | null> | undefined;

export function dataSources(value: any): DataSources | null {
  if (!states.has(value?.index?.state)) return null;
  const since = value.index.since;
  return {
    index: { state: value.index.state, reason: typeof value.index.reason === "string" ? value.index.reason : null, since: typeof since === "string" && Number.isFinite(Date.parse(since)) ? since : null },
    node: { synced: value.node?.online === true && value.node?.synced === true },
  };
}

/** One request at a time, and none when the last answer is recent. A status that cannot be read is unknown, never the old one. */
export function readSources(url: string, maxAge = 30_000): Promise<DataSources | null> {
  if (reading) return reading;
  if (Date.now() - readAt < maxAge) return Promise.resolve(snapshot);
  reading = requestJson(url).then(dataSources, () => null).then(value => {
    snapshot = value; readAt = Date.now(); reading = undefined;
    listeners.forEach(listener => listener());
    return value;
  });
  return reading;
}

export const indexClosed = (sources: DataSources | null) => sources?.index.state === "closed" || sources?.index.state === "off";

/** After a refusal: could the index answer now? An unreadable status is not a yes. */
export async function indexMayAnswer(): Promise<boolean> {
  const refusal = getIndexRefusal();
  if (!refusal) return true;
  const sources = await readSources(refusal.sources);
  return !!sources && !indexClosed(sources);
}

const getSnapshot = () => snapshot;
/** The current state, read once and then every five minutes while the page is visible, or when a section is refused. */
export function useDataSources(url: string): DataSources | null {
  useEffect(() => {
    const read = () => { if (!document.hidden) void readSources(url, 60_000); };
    // The refusal is newer than the last status: ask again, unless that status already says so.
    const refused = () => { if (!indexClosed(snapshot)) void readSources(url, 5_000); };
    read();
    const timer = setInterval(read, 300_000), stop = subscribeIndexRefusal(refused);
    document.addEventListener("visibilitychange", read);
    return () => { clearInterval(timer); stop(); document.removeEventListener("visibilitychange", read); };
  }, [url]);
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, getSnapshot);
}
