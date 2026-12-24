import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { FunctionFragment } from "ethers";
import { isSelector, methodName, methodSignature } from "../src/method-names.ts";

const source = await readFile(new URL("../src/method-names.ts", import.meta.url), "utf8");
const rows = [...source.matchAll(/^ {2}"(0x[^"]*)": "([^"]*)",$/gm)].map(([, selector, signature]) => [selector, signature]);

test("every selector of the table is the one of its signature", () => {
  assert.ok(rows.length > 90);
  for (const [selector, signature] of rows) {
    assert.equal(FunctionFragment.from(`function ${signature}`).selector, selector, signature);
    assert.equal(FunctionFragment.from(`function ${signature}`).format("sighash"), signature, "written in its canonical form");
  }
  assert.equal(new Set(rows.map(([selector]) => selector)).size, rows.length);
});

test("a known selector is named, everything else stays as it is", () => {
  assert.equal(methodName("0xA9059CBB"), "transfer");
  assert.equal(methodSignature("0xa9059cbb"), "transfer(address,uint256)");
  for (const value of ["0x03d8da5a", "0x00000000", "transfer", "contract_call", "constructor", ""]) { assert.equal(methodName(value), value); assert.equal(methodSignature(value), undefined); }
  assert.equal(methodSignature(null), undefined);
  assert.ok(isSelector("0x03d8da5a")); assert.ok(!isSelector("0x03d8da")); assert.ok(!isSelector(undefined));
});
