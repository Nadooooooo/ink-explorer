// Answers kept for a moment. Readers who ask for the same thing at the same time share one read: without
// that, every reader of a busy page would start it again at the instant the kept answer ends.
import { remember } from "./bounded-map.mjs";

/**
 * @param {object} options
 * @param {(loader: () => Promise<any>) => Promise<{value: any, freshness: object}>} options.observe
 *   runs a read and gives its value with the age of its sources
 * @param {(freshness: object) => void} options.record  notes that age on the answer of the reader who asked
 */
export function createAnswerCache({ observe, record, limit = 1000, now = Date.now }) {
  const kept = new Map(), reading = new Map();
  return async function cached(key, ttl, loader) {
    const hit = kept.get(key);
    if (hit && now() - hit.at < ttl) { record(hit.freshness); return hit.value; }
    let job = reading.get(key);
    if (!job) {
      // A failed read is told to those who waited for it, and never kept.
      job = observe(loader).then(({ value, freshness }) => {
        const entry = { at: now(), value, freshness };
        remember(kept, key, entry, limit);
        return entry;
      }).finally(() => reading.delete(key));
      reading.set(key, job);
    }
    const entry = await job;
    record(entry.freshness);
    return entry.value;
  };
}
