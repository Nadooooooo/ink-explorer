import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({ resolve(specifier, context, next) { try { return next(specifier, context); } catch (error) { if (specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier)) return next(`${specifier}.ts`, context); throw error; } } });
const { emptyLedgerPage, updateLedgerPage } = await import("../src/ledger-page.ts");

const row = (block, position) => ({ hash: `0x${block}-${position}`, block_hash: `0x${block}`, block_number: block, position });
const live = (head, rows) => ({ connected: true, sequence: head, network: { online: true, synced: true, stale: false }, block: { height: head, hash: `0x${head}` }, blocks: [{ height: head, hash: `0x${head}` }], transactions: rows });
const page = (rows, next = { block_number: rows.at(-1).block_number, index: rows.at(-1).position }) => ({ items: rows, next_page_params: next });
const shown = (rows, frame, next) => updateLedgerPage(emptyLedgerPage("k"), { type: "indexed", page: page(rows, next) }, { key: "k", kind: "transactions", streaming: true, holding: false, live: frame }).visible.items.map(item => item.hash);

test("a live window older than the list never shows rows of the next page", () => {
  assert.deepEqual(shown([row(12, 1), row(12, 0), row(11, 3)], live(11, [row(11, 4), row(11, 3), row(11, 2), row(10, 5)])), ["0x12-1", "0x12-0", "0x11-4", "0x11-3"]);
});
test("a live window newer than the list keeps every row", () => {
  assert.deepEqual(shown([row(10, 1), row(10, 0)], live(12, [row(12, 0), row(11, 0)])), ["0x12-0", "0x11-0", "0x10-1", "0x10-0"]);
});
test("a list without a next page hides nothing", () => {
  assert.deepEqual(shown([row(12, 0)], live(12, [row(12, 0), row(11, 0)]), null), ["0x12-0", "0x11-0"]);
});

const block = height => ({ height, hash: `0x${height}` });
const blockContext = frame => ({ key: "b", kind: "blocks", streaming: true, holding: false, live: frame });
const heights = state => state.visible.items.map(item => item.height);
const range = (top, count) => Array.from({ length: count }, (_, index) => block(top - index));
test("blocks that arrive before the page is turned are never shown on two pages", () => {
  // The first page is read again, thirty blocks later, while the live stream is silent.
  const silent = blockContext({ connected: false }), first = { items: range(100, 50), next_page_params: { block_number: 51 } }, again = { items: range(130, 50), next_page_params: { block_number: 81 } };
  const shownFirst = updateLedgerPage(updateLedgerPage(emptyLedgerPage("b"), { type: "indexed", page: first }, silent), { type: "indexed", page: again }, silent);
  assert.deepEqual(heights(shownFirst), range(130, 50).map(item => item.height)); assert.equal(shownFirst.visible.next_page_params.block_number, 81);
  // The next page starts right under the last row.
  assert.equal(heights(shownFirst).at(-1), again.next_page_params.block_number);
});
test("live blocks older than the list stay on the next page, newer ones are added", () => {
  const frame = { connected: true, network: { online: true, synced: true, stale: false }, blocks: range(12, 6), transactions: [] };
  const state = updateLedgerPage(emptyLedgerPage("b"), { type: "indexed", page: { items: [block(11), block(10), block(9)], next_page_params: { block_number: 9 } } }, blockContext(frame));
  assert.deepEqual(heights(state), [12, 11, 10, 9]);
});
