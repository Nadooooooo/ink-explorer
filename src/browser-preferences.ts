// Persistence is optional: privacy settings must never prevent browsing.
const languageKey = "ink-observer-language";

export function savedLanguage(): string | null {
  try { return localStorage.getItem(languageKey); }
  catch { return null; }
}

export function saveLanguage(value: string): void {
  try { localStorage.setItem(languageKey, value); }
  catch { /* The selected language remains in the URL and current session. */ }
  announceLanguage(value);
}

/** Tells the server which language to write the next page in, so it does not open in another one first. */
export function announceLanguage(value: string): void {
  try { document.cookie = `ink-language=${value}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`; }
  catch { /* Without it, the page changes language once loaded. */ }
}
