import { indexMayAnswer } from "./data-sources.ts";

// A refusal that passes by itself: a busy source, a lost connection, an answer
// that took too long. A missing record or a refused parameter never does.
// "index" is the third case: the index is closed to this explorer, for hours maybe.
// The page may ask again, but only once the API says that the index could answer.
export type Passing = boolean | "index";
const passingMessages = new Set(["Data source unavailable", "nodeUnavailable", "requestTimeout", "apiConnectionFailed"]);
export function isPassing(error: unknown): Passing {
  if (!(error instanceof Error)) return false;
  return (error as Error & { passing?: Passing }).passing ?? passingMessages.has(error.message);
}

/** Soon at first, then less and less often, so an outage is not made worse by its readers. */
export const recoveryDelay = (failures: number) => Math.min(60_000, 5_000 * 2 ** Math.max(0, failures - 1));

/** A closed index is looked at after one minute, then every two, four and five minutes. */
export const indexRecheckDelay = (refusals: number) => Math.min(300_000, 60_000 * 2 ** Math.max(0, refusals - 1));

/** Waits its turn. A hidden or offline page waits longer; a connection that returns ends the wait. */
function waitTurn(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const page = typeof document === "undefined" ? undefined : document;
    let due = Date.now() + delay, timer: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      clearTimeout(timer); signal.removeEventListener("abort", cancel);
      page?.removeEventListener("visibilitychange", check); globalThis.removeEventListener?.("online", online);
    };
    const cancel = () => { leave(); reject(signal.reason); };
    const check = () => {
      clearTimeout(timer);
      if (page?.hidden || globalThis.navigator?.onLine === false) return;
      const left = due - Date.now();
      if (left <= 0) { leave(); resolve(); } else timer = setTimeout(check, left);
    };
    const online = () => { due = 0; check(); };
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    page?.addEventListener("visibilitychange", check); globalThis.addEventListener?.("online", online);
    check();
  });
}

/** Waits until the API no longer calls its index closed. It reads a small local status, never the index. */
export async function waitForIndex(refusals: number, signal: AbortSignal, mayAnswer: () => Promise<boolean> = indexMayAnswer) {
  do await waitTurn(indexRecheckDelay(refusals++), signal); while (!await mayAnswer());
  signal.throwIfAborted();
}

/**
 * A heavy search that ran out of time, in the browser or on the server (504), is not tried again
 * by itself: each try costs the index as much as the first. The reader starts it again.
 */
export function searchRefusal(error: unknown): unknown {
  const message = error instanceof Error ? error.message : "";
  return message === "requestTimeout" || message === "Transaction search timed out"
    ? Object.assign(new Error("requestTimeout"), { passing: false }) : error;
}

/** Reads until an answer arrives. Each passing refusal is reported, then the same read is tried again. */
export async function readUntilAnswered<T>(read: () => Promise<T>, signal: AbortSignal, onRefused: (error: Error) => void): Promise<T> {
  for (let failures = 0, closures = 0; ;) {
    try { return await read(); } catch (error) {
      const passing = isPassing(error);
      if (signal.aborted || !passing) throw error;
      onRefused(error as Error);
      if (passing === "index") await waitForIndex(++closures, signal);
      else await waitTurn(recoveryDelay(++failures), signal);
    }
  }
}
