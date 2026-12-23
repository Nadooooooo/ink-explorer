import assert from "node:assert/strict";
import { test } from "node:test";
import { remember } from "../server/bounded-map.mjs";
import { isAddress, isData, isHash, isoTime, integer, paddedInteger, paddedQuantity, quantity, toHex, word, wordValue } from "../server/chain-values.mjs";

test("values of the chain are read exactly or not at all", () => {
  assert.equal(quantity("0x0"), 0n); assert.equal(quantity("0x1F"), 31n); assert.equal(integer("0x10"), 16);
  for (const value of ["0x", "0x01", "1", "0xg", 1, null, undefined, `0x1${"0".repeat(65)}`]) assert.equal(quantity(value), null, String(value));
  assert.equal(paddedQuantity("0x01"), 1n); assert.equal(paddedInteger(`0x${word(7)}`), 7); assert.equal(paddedQuantity(`0x${"0".repeat(65)}`), null);
  assert.equal(integer("0x20000000000000"), null, "beyond what a number holds exactly");
  assert.equal(wordValue(`0x${word(5)}`), 5n); assert.equal(wordValue("0x5"), null); assert.equal(toHex(255), "0xff");
  assert.ok(isAddress(`0x${"aB".repeat(20)}`)); assert.ok(isHash(`0x${word(1)}`)); assert.ok(isData("0x")); assert.ok(isData("0x00ff"));
  for (const value of ["0x1", undefined, [`0x${"1".repeat(40)}`]]) { assert.equal(isAddress(value), false); assert.equal(isHash(value), false); }
  assert.equal(isData("0x0"), false);
  assert.equal(isoTime(1_700_000_000), "2023-11-14T22:13:20.000000Z");
});

test("a bounded map keeps the entries written last", () => {
  const map = new Map();
  for (const key of ["a", "b", "a", "c"]) remember(map, key, key, 2);
  assert.deepEqual([...map.keys()], ["a", "c"], "writing an entry again makes it the newest");
});
