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
