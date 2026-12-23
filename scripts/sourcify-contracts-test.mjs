import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSourcify, forgetUnknown, SourcifyRefusal, SourcifyUnavailableError } from "../server/sourcify.mjs";
import { contractRow, createContractsFamily, solidityVersions, verifiedContract, vyperVersions } from "../server/node/contracts.mjs";
import { readContracts } from "../server/node/proxies.mjs";

const CHAIN = 57073;
const at = index => `0x${index.toString(16).padStart(40, "0")}`;
const word = address => `0x${address.slice(2).padStart(64, "0")}`;
const ZERO = `0x${"0".repeat(64)}`;
const IMPLEMENTATION = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const ADMIN = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";
const BEACON = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });

function verified(address, overrides = {}) {
  return { matchId: "42", match: "exact_match", creationMatch: "exact_match", runtimeMatch: "exact_match", verifiedAt: "2026-12-01T00:00:00Z", chainId: String(CHAIN), address,
    abi: [{ type: "function", name: "total", inputs: [], outputs: [{ type: "uint256", name: "" }], stateMutability: "view" }],
    sources: { "lib/Math.sol": { content: "// SPDX-License-Identifier: GPL-3.0-or-later\nlibrary Math {}" }, "src/Vault.sol": { content: "// SPDX-License-Identifier: MIT\ncontract Vault {}" } },
    compilation: { name: "Vault", language: "Solidity", compilerVersion: "0.8.28+commit.7893614a", fullyQualifiedName: "src/Vault.sol:Vault", compilerSettings: { evmVersion: "cancun", optimizer: { enabled: true, runs: 1000 } } },
    creationBytecode: { onchainBytecode: "0x6001", transformationValues: { constructorArguments: "0x0a" } }, runtimeBytecode: { transformationValues: { libraries: { "lib/Math.sol:Math": at(9) } } }, ...overrides };
}
const absent = address => ({ match: null, creationMatch: null, runtimeMatch: null, chainId: String(CHAIN), address });

// `contracts` maps an address to a Sourcify answer; everything else is unknown to it.
function fakeSourcify({ contracts = {}, list = [], status, headers, options = {} } = {}) {
  const calls = [], state = { status, headers };
  const fetcher = async url => {
    calls.push(url);
    if (state.status) return new Response("busy", { status: state.status, headers: state.headers });
    const parsed = new URL(url), one = /\/contract\/\d+\/(0x\w+)$/.exec(parsed.pathname);
    if (one) { const found = contracts[one[1].toLowerCase()]; return found ? json(200, found) : json(404, absent(one[1])); }
    const after = parsed.searchParams.get("afterMatchId"), start = after ? list.findIndex(item => item.matchId === after) + 1 : 0;
    return json(200, { results: list.slice(start, start + Number(parsed.searchParams.get("limit"))) });
  };
  return { sourcify: createSourcify({ chainId: CHAIN, fetcher, ...options }), calls, state };
}
function fakeChain({ code = {}, slots = {}, calls = {}, balance = "0x10", down = false } = {}) {
  const asked = [];
  return { asked, async batch(items) {
    asked.push(items);
    if (down) throw new Error("node down");
    return items.map(([method, params]) => {
      if (method === "eth_getCode") return code[params[0].toLowerCase()] ?? "0x60";
      if (method === "eth_getBalance") return balance;
      if (method === "eth_getStorageAt") return slots[`${params[0].toLowerCase()}:${params[1]}`] ?? ZERO;
      return calls[params[0].to.toLowerCase()] ?? new Error("reverted");
    });
  } };
}
const indexState = (open, mode = "instance") => ({ usable: () => open, closed: () => !open, status: () => ({ mode, state: open ? "open" : "closed" }) });
function family({ sourcify, chain = fakeChain(), open = false, mode, fetchJson = async () => { throw new Error("no network"); } }) {
  const made = createContractsFamily({ chain, chainId: CHAIN, cached: (_key, _ttl, load) => load(), fetchJson, indexSource: indexState(open, mode), explorerApi: "https://index/api/v2",
    dataDir: "/nonexistent", tokens: { list: async () => [], get: async () => null }, communityTags: { enrich: async value => value }, sourcify });
  return { made, ask: (suffix, query = "", error) => made.answer({ suffix, params: new URLSearchParams(query), error, signal: undefined }) };
}

test("an exact match has the shape of the index, with the node's facts", async () => {
  const address = at(0x101), { sourcify } = fakeSourcify({ contracts: { [address]: verified(address) } });
  const value = await family({ sourcify }).ask(`smart-contracts/${address}`);
  assert.equal(value.name, "Vault"); assert.equal(value.language, "solidity"); assert.equal(value.compiler_version, "v0.8.28+commit.7893614a");
  assert.equal(value.file_path, "src/Vault.sol"); assert.match(value.source_code, /contract Vault/);
  assert.deepEqual(value.additional_sources.map(source => source.file_path), ["lib/Math.sol"]);
  assert.equal(value.license_type, "mit"); assert.equal(value.optimization_enabled, true); assert.equal(value.optimization_runs, 1000); assert.equal(value.evm_version, "cancun");
  assert.equal(value.constructor_args, "0x0a"); assert.equal(value.deployed_bytecode, "0x60"); assert.equal(value.is_fully_verified, true); assert.equal(value.is_partially_verified, false);
  assert.deepEqual(value.external_libraries, [{ name: "lib/Math.sol:Math", address_hash: at(9) }]);
  // Every field the index gives for a verified contract is present, even when it is null.
  for (const key of ["additional_sources", "source_code", "external_libraries", "sourcify_repo_url", "implementations", "constructor_args", "verified_twin_address_hash", "file_path", "is_verified_via_eth_bytecode_db", "name", "is_verified", "compiler_settings", "deployed_bytecode", "compiler_version", "is_changed_bytecode", "is_partially_verified", "license_type", "abi", "is_fully_verified", "is_verified_via_verifier_alliance", "creation_bytecode", "language", "decoded_constructor_args", "evm_version", "is_blueprint", "certified", "creation_status", "conflicting_implementations", "is_verified_via_sourcify", "proxy_type", "optimization_enabled", "optimization_runs", "verified_at", "can_be_visualized_via_sol2uml"])
    assert.ok(key in value, key);
});

test("a partial match is said to be partial; what Sourcify does not state stays null", async () => {
  const address = at(0x102), { sourcify } = fakeSourcify({ contracts: { [address]: verified(address, { match: "match", creationMatch: null, creationBytecode: { onchainBytecode: null, transformationValues: null }, runtimeBytecode: { transformationValues: {} } }) } });
  const value = await family({ sourcify, chain: fakeChain({ down: true }) }).ask(`smart-contracts/${address}`);
  assert.equal(value.is_fully_verified, false); assert.equal(value.is_partially_verified, true);
  assert.equal(value.constructor_args, null); assert.equal(value.creation_bytecode, null); assert.equal(value.deployed_bytecode, null); assert.equal(value.creation_status, null);
});

test("optimizer and license are never guessed", () => {
  const record = (language, settings, content = "contract A {}") => ({ language, settings, sources: [{ file: "a", content }], qualifiedName: "a:A", match: "match", libraries: [], abi: [] });
  const read = value => verifiedContract(value, { chainId: CHAIN, address: at(1) });
  assert.deepEqual([read(record("Solidity", {})).optimization_enabled, read(record("Solidity", {})).optimization_runs], [false, null]);
  assert.equal(read(record("Vyper", {})).optimization_enabled, null);
  assert.equal(read(record("Vyper", { optimize: "none" })).optimization_enabled, false);
  assert.equal(read(record("Vyper", { optimize: "gas" })).optimization_enabled, true);
  assert.equal(read(record("Solidity", null)).optimization_enabled, null);
  assert.equal(read(record("Solidity", {})).license_type, "none");
  assert.equal(read(record("Solidity", {}, "// SPDX-License-Identifier: Apache-2.0")).license_type, "apache_2_0");
  assert.equal(read(record("Solidity", {}, "// SPDX-License-Identifier: Zlib")).license_type, "Zlib");
});

test("a contract Sourcify does not know: the index is asked while it is open, then the answer says so", async () => {
  const address = at(0x103), suffix = `smart-contracts/${address}`;
  const { sourcify } = fakeSourcify();
  assert.equal(await family({ sourcify, open: true }).ask(suffix), undefined);
  for (const [open, error] of [[false, undefined], [true, new Error("index failed")]]) {
    const value = await family({ sourcify, open }).ask(suffix, "", error);
    assert.equal(value.is_verified, false); assert.equal(value._ink_sourcify, "unknown"); assert.equal(value.deployed_bytecode, "0x60"); assert.ok(!("source_code" in value));
  }
});

test("an address without code is not found; Sourcify down is an outage, not an unverified contract", async () => {
  const empty = at(0x104), other = at(0x105);
  const unknown = fakeSourcify();
  await assert.rejects(family({ sourcify: unknown.sourcify, chain: fakeChain({ code: { [empty]: "0x" } }) }).ask(`smart-contracts/${empty}`), error => error.status === 404);
  const down = fakeSourcify({ status: 503 });
  await assert.rejects(family({ sourcify: down.sourcify }).ask(`smart-contracts/${other}`), { message: "verifiedSourceUnavailable" });
  assert.equal(await family({ sourcify: down.sourcify, open: true }).ask(`smart-contracts/${other}`), undefined);
  await assert.rejects(family({ sourcify: unknown.sourcify, chain: fakeChain({ down: true }) }).ask(`smart-contracts/${other}`), /node down/);
});

test("proxies are resolved from the node's state", async () => {
  const [plain, slot, minimal, account, beaconed, older, wallet] = [1, 2, 3, 4, 5, 6, 7].map(index => at(0x200 + index)), target = at(0xabc), beacon = at(0xbeac);
  const chain = fakeChain({
    code: { [minimal]: `0x363d3d373d3d3d363d73${target.slice(2)}5af43d82803e903d91602b57fd5bf3`, [account]: `0xef0100${target.slice(2)}`, [wallet]: "0x" },
    slots: { [`${slot}:${IMPLEMENTATION}`]: word(target), [`${slot}:${ADMIN}`]: word(at(0xad)), [`${beaconed}:${BEACON}`]: word(beacon), [`${older}:0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3`]: word(target) },
    calls: { [beacon]: word(target) },
  });
  const facts = await readContracts(chain, [plain, slot, minimal, account, beaconed, older, wallet]);
  assert.deepEqual(facts.map(fact => fact.proxyType), [null, "eip1967", "eip1167", "eip7702", "eip1967_beacon", "eip1967_oz", null]);
  assert.deepEqual(facts.map(fact => fact.implementation?.toLowerCase() ?? null), [null, target, target, target, target, target, null]);
  assert.equal(facts[1].admin.toLowerCase(), at(0xad)); assert.equal(facts[6].code, "0x");
  assert.equal(chain.asked.length, 2, "one batch for the contracts, one for the beacons");
});

test("a proxy names its implementation, so that its interface can be used", async () => {
  const proxy = at(0x301), target = at(0x302), { sourcify } = fakeSourcify({ contracts: { [target]: verified(target) } });
  const value = await family({ sourcify, chain: fakeChain({ slots: { [`${proxy}:${IMPLEMENTATION}`]: word(target) } }) }).ask(`smart-contracts/${proxy}`);
  assert.equal(value.is_verified, false); assert.equal(value.proxy_type, "eip1967");
  assert.deepEqual(value.implementations, [{ address_hash: target, name: "Vault" }]);
});

test("the list pages with Sourcify's cursor and completes rows with bounded reads", async () => {
  const list = Array.from({ length: 30 }, (_, index) => ({ match: "match", creationMatch: "match", runtimeMatch: "match", chainId: String(CHAIN), address: at(0x1000 + index), matchId: String(900 - index), verifiedAt: "2026-12-01T00:00:00Z" }));
  const contracts = Object.fromEntries(list.slice(1).map(item => [item.address, verified(item.address, { matchId: item.matchId })]));
  const { sourcify, calls } = fakeSourcify({ list, contracts }), { ask } = family({ sourcify, chain: fakeChain({ code: { [at(0x1002)]: "0x" } }) });
  const first = await ask("smart-contracts");
  assert.equal(first.items.length, 24); assert.deepEqual(first.next_page_params, { after_match_id: "877" });
  assert.equal(first.items[0].address.name, null, "a name that could not be read is not invented");
  assert.equal(first.items[1].address.name, "Vault"); assert.equal(first.items[1].coin_balance, "16"); assert.equal(first.items[1].has_constructor_args, true); assert.equal(first.items[2].address.is_contract, false);
  assert.equal(calls.length, 25);
  await ask("smart-contracts"); assert.equal(calls.length, 27, "only the list and the one name still missing are read again");
  const second = await ask("smart-contracts", "after_match_id=877");
  assert.equal(second.items.length, 6); assert.equal(second.next_page_params, null);
});

test("filters Sourcify cannot answer exactly are declined; an address is answered", async () => {
  const address = at(0x401), { sourcify } = fakeSourcify({ contracts: { [address]: verified(address) } }), { ask } = family({ sourcify });
  for (const query of ["q=token", "filter=solidity", "sort=balance&order=asc", "smart_contract_id=12", "after_match_id=x", "after_match_id=1&after_match_id=2"]) assert.equal(await ask("smart-contracts", query), undefined, query);
  assert.equal((await ask("smart-contracts", `q=${address}`)).items[0].address.hash, address);
});

test("a list row keeps the keys of the index", () => {
  const row = contractRow({ address: at(1), verifiedAt: null }, null, undefined);
  assert.deepEqual(Object.keys(row).filter(key => !key.startsWith("_ink")).sort(), ["address", "certified", "coin_balance", "compiler_version", "has_constructor_args", "language", "license_type", "market_cap", "optimization_enabled", "reputation", "transactions_count", "verified_at"]);
  assert.equal(row.coin_balance, null); assert.equal(row.optimization_enabled, null);
});

test("malformed answers are an outage", async () => {
  const address = at(0x501);
  for (const body of [{}, verified(at(1)), verified(address, { chainId: "1" }), verified(address, { sources: { a: {} } }), verified(address, { sources: null }), verified(address, { match: "perfect" })]) {
    const sourcify = createSourcify({ chainId: CHAIN, fetcher: async () => json(200, body) });
    await assert.rejects(sourcify.contract(address), SourcifyUnavailableError);
  }
  const big = createSourcify({ chainId: CHAIN, maxAnswer: 100, fetcher: async () => json(200, verified(address)) });
  await assert.rejects(big.contract(address), SourcifyUnavailableError);
  await assert.rejects(createSourcify({ chainId: CHAIN, fetcher: async () => json(200, { results: [{ address: "0x1" }] }) }).list({ limit: 1 }), SourcifyUnavailableError);
});

test("a refusal pauses every read, and the minute's allowance is a hard limit", async () => {
  let clock = 1_800_000_000_000;
  const busy = fakeSourcify({ status: 429, headers: { "retry-after": "30" }, options: { now: () => clock } });
  await assert.rejects(busy.sourcify.contract(at(0x601)), SourcifyUnavailableError);
  await assert.rejects(busy.sourcify.contract(at(0x601)), SourcifyUnavailableError);
  assert.equal(busy.calls.length, 1);
  busy.state.status = undefined; clock += 31000;
  assert.equal(await busy.sourcify.contract(at(0x601)), null); assert.equal(busy.calls.length, 2);
  const small = fakeSourcify({ options: { allowance: 2, now: () => clock } });
  for (const index of [1, 2]) await small.sourcify.contract(at(0x610 + index));
  await assert.rejects(small.sourcify.contract(at(0x613)), SourcifyUnavailableError); assert.equal(small.calls.length, 2);
});

test("a contract just verified is no longer called unknown", async () => {
  const address = at(0x701), contracts = {}, { sourcify, calls } = fakeSourcify({ contracts });
  assert.equal(await sourcify.contract(address), null);
  contracts[address] = verified(address);
  assert.equal(await sourcify.contract(address), null); assert.equal(calls.length, 1);
  forgetUnknown(CHAIN, address);
  assert.equal((await sourcify.contract(address)).name, "Vault");
});

test("verified code is kept on disk, checked once a day, served during an outage, and bounded", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ink-sourcify-"));
  try {
    let clock = Date.now();
    const address = at(0x801), contracts = { [address]: verified(address) };
    const { sourcify, calls, state } = fakeSourcify({ contracts, options: { directory, now: () => clock } });
    await sourcify.contract(address); await sourcify.contract(address); assert.equal(calls.length, 1);
    clock += 25 * 3600_000;
    await sourcify.contract(address); assert.equal(calls.length, 2); assert.match(calls[1], /fields=matchId$/);
    clock += 25 * 3600_000; state.status = 500;
    assert.equal((await sourcify.contract(address)).name, "Vault");
    clock += 3600_000; state.status = undefined; delete contracts[address];
    assert.equal(await sourcify.contract(address), null, "a withdrawn verification is no longer shown");
    assert.equal((await readdir(directory)).length, 0);

    const many = Object.fromEntries([1, 2, 3, 4, 5, 6].map(index => [at(0x810 + index), verified(at(0x810 + index), { sources: { "a.sol": { content: "x".repeat(4000) } } })]));
    const bounded = fakeSourcify({ contracts: many, options: { directory, maxStored: 12000 } });
    for (const key of Object.keys(many)) await bounded.sourcify.contract(key);
    const sizes = await Promise.all((await readdir(directory)).map(async name => (await stat(path.join(directory, name))).size));
    assert.ok(sizes.length > 0 && sizes.reduce((sum, size) => sum + size, 0) <= 12000);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("one request serves the visitors who open the same contract together", async () => {
  const address = at(0x901), { sourcify, calls } = fakeSourcify({ contracts: { [address]: verified(address) } });
  await Promise.all([sourcify.contract(address), sourcify.contract(address), sourcify.contract(address)]);
  assert.equal(calls.length, 1);
});

test("the form asks the index for its needs while it takes verifications, Sourcify's otherwise", async () => {
  const { sourcify } = fakeSourcify();
  const fetchJson = async url => /soliditylang/.test(url) ? { builds: [{ longVersion: "0.8.27+commit.40a35a09" }, { longVersion: "bad" }, { longVersion: "0.8.28+commit.7893614a" }] }
    : [{ assets: [{ name: "vyper.0.4.3+commit.bff19ea2.darwin" }, { name: "vyper.0.4.3+commit.bff19ea2.linux" }] }, { assets: null }];
  assert.equal(await family({ sourcify, open: true }).ask("smart-contracts/verification/config"), undefined);
  for (const options of [{ open: false }, { open: true, mode: "keyed" }]) {
    const value = await family({ sourcify, fetchJson, ...options }).ask("smart-contracts/verification/config");
    assert.equal(value._ink_destination, "sourcify"); assert.deepEqual(value.solidity_compiler_versions, ["v0.8.28+commit.7893614a", "v0.8.27+commit.40a35a09"]); assert.deepEqual(value.vyper_compiler_versions, ["v0.4.3+commit.bff19ea2"]);
  }
  assert.deepEqual((await family({ sourcify }).ask("smart-contracts/verification/config")).solidity_compiler_versions, [], "no list: the form lets the version be typed");
  assert.deepEqual([solidityVersions(null), vyperVersions({})], [[], []]);
});

test("a refused submission keeps Sourcify's reason", async () => {
  const sourcify = createSourcify({ chainId: CHAIN, fetcher: async () => json(400, { customCode: "unsupported_compiler", message: "No such compiler", errorId: "x" }) });
  await assert.rejects(sourcify.verifyStandardJson(at(1), {}), error => error instanceof SourcifyRefusal && error.status === 400 && error.code === "unsupported_compiler" && error.message === "No such compiler");
});
