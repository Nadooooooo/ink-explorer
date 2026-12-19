// Follows a record while the upstream index is still completing it (pending updates, empty first answers).
import { readUntilAnswered } from "./recovery.ts";

type Answer = { is_pending_update?: unknown; meta?: { status?: unknown } | null; items?: unknown[] } | null | undefined;

/** The index tells when it has not finished a record: an empty answer is then not a fact. */
export const stillIndexing = (value: Answer) => value?.is_pending_update === true || value?.meta?.status === 2 && !value.items?.length;

/** Reads a record, then again while the index completes it. A failed second look keeps the first answer.
 *  With `onRefused`, a passing refusal of the first look is reported and tried again. */
export async function followIndex<T extends Answer>(read: () => Promise<T>, onValue: (value: T) => void, signal: AbortSignal, { delay = 3000, reads = 20, onRefused }: { delay?: number; reads?: number; onRefused?: (error: Error) => void } = {}) {
  let value = onRefused ? await readUntilAnswered(read, signal, onRefused) : await read();
  if (!signal.aborted) onValue(value);
  for (let left = reads; left > 0 && !signal.aborted && stillIndexing(value); left--) {
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, delay);
      signal.addEventListener("abort", done);
    });
    if (signal.aborted) return;
    try { value = await read(); } catch { continue; }
    if (!signal.aborted) onValue(value);
  }
}
