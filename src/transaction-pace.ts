/**
 * How soon a transaction page reads its record again. A record of our own node
 * (`is_pending_update`) has no names or decoded call yet, so it is read again
 * quickly, three times, then at the usual pace. `seen` runs as each value
 * arrives, before the next delay is chosen: React state would still hold the
 * previous record at that moment.
 */
export function transactionPace(quick = 600, usual = 5000) {
  let pending = false, reads = 0;
  return {
    seen(value: unknown) { pending = (value as {is_pending_update?: unknown} | null | undefined)?.is_pending_update === true; },
    next() { return pending && ++reads <= 3 ? quick * reads : usual; },
  };
}
