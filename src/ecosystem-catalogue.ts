// The Ink ecosystem catalogue (/apps), with descriptions loaded on demand in the visitor's language.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Locale } from "./i18n";
import catalogueUrl from "./ink-ecosystem.json?url";
import ar from "./ecosystem-summaries/ar.json?url";
import bn from "./ecosystem-summaries/bn.json?url";
import es from "./ecosystem-summaries/es.json?url";
import fr from "./ecosystem-summaries/fr.json?url";
import hi from "./ecosystem-summaries/hi.json?url";
import ja from "./ecosystem-summaries/ja.json?url";
import pt from "./ecosystem-summaries/pt.json?url";
import ru from "./ecosystem-summaries/ru.json?url";
import zh from "./ecosystem-summaries/zh.json?url";

export type InkApp = (typeof import("./ink-ecosystem.json"))[number];
type Summaries = Readonly<Record<string, string>>;
// The catalogue itself holds the English descriptions.
const summaryUrls: Partial<Record<Locale, string>> = { ar, bn, es, fr, hi, ja, pt, ru, zh };
const loaded = new Map<string, unknown>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

// Plain files rather than modules: a browser may remember a failed module import, so a retry could never succeed.
function load(url: string): Promise<void> {
  if (loaded.has(url)) return Promise.resolve();
  const current = pending.get(url);
  if (current) return current;
  const work = fetch(url, { signal: AbortSignal.timeout(20_000) }).then(async response => {
    if (!response.ok) throw new Error(`Application directory: HTTP ${response.status}`);
    loaded.set(url, await response.json());
    for (const listener of listeners) listener();
  }).finally(() => pending.delete(url));
  pending.set(url, work);
  return work;
}

/** Only the directory needs these files, so they stay out of the script every page downloads. */
export async function loadEcosystem(locale: Locale): Promise<void> {
  const summaries = summaryUrls[locale];
  // Without its translation, the directory still works in English.
  await Promise.all([load(catalogueUrl), summaries && load(summaries).catch(() => {})]);
}

export const isEcosystemPath = (path = location.pathname) => /^(?:\/testnet)?\/apps(?:\/|$)/.test(path);

export function useEcosystem(locale: Locale) {
  const apps = useSyncExternalStore(subscribe, () => loaded.get(catalogueUrl) as readonly InkApp[] | undefined);
  const summaries = useSyncExternalStore(subscribe, () => loaded.get(summaryUrls[locale] ?? "") as Summaries | undefined);
  const [error, setError] = useState<Error>();
  const read = useCallback(() => {
    setError(undefined);
    loadEcosystem(locale).catch(setError);
  }, [locale]);
  useEffect(read, [read]);
  return { apps, summaries, error, retry: read };
}
