import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { test } from "node:test";
import { keccak256, toUtf8Bytes } from "ethers";
import { IndexUnavailableError } from "../server/index-source.mjs";
import { createSourceVerification, sourcifyVerification, verificationDestination } from "../server/source-verification.mjs";
import { SourcifyRefusal, SourcifyUnavailableError } from "../server/sourcify.mjs";

const address = `0x${"ab".repeat(20)}`;
const JOB = "550e8400-e29b-41d4-a716-446655440000";
const input = { language: "Solidity", sources: { "src/Vault.sol": { content: "contract Vault {}" }, "src/Other.sol": { content: "contract Other {}" } }, settings: { optimizer: { enabled: true } } };
const body = (overrides = {}) => ({ address, consent: true, method: "standard-input", destination: "sourcify", compiler_version: "v0.8.28+commit.7893614a", contract_name: "Vault", source: JSON.stringify(input), ...overrides });

const index = (closed, mode = "instance", fetcher) => ({ closed: () => closed, status: () => ({ mode }), fetch: fetcher || (async () => { throw new Error("the index must not be asked"); }) });
let visitor = 0;
function service({ closed = true, mode, sourcify = {}, fetcher, makeSocket } = {}) {
  const sent = [];
  const handle = createSourceVerification({ api: "https://index/api/v2", socketOrigin: "https://index", browserOrigin: "https://site", chainId: 57073, indexSource: index(closed, mode, fetcher), makeSocket,
    send: (_res, status, value) => { sent.push({ status, value }); return { status, value }; },
    sourcify: { verifyStandardJson: async () => JOB, verifyMetadata: async () => JOB, job: async () => ({ done: false }), ...sourcify } });
  const remoteAddress = `10.0.0.${++visitor}`;
  const post = async (value, headers = {}) => {
    const req = Object.assign(Readable.from([Buffer.from(typeof value === "string" ? value : JSON.stringify(value))]), { method: "POST", headers: { "content-type": "application/json", ...headers }, socket: { remoteAddress } });
    await handle(req, {}, "/api/verification/submit"); return sent.at(-1);
  };
  const status = async ticket => { await handle({ method: "GET", headers: {} }, {}, `/api/verification/status/${ticket}`); return sent.at(-1); };
  return { post, status };
}

test("sources go to the index only while it is open without a key", () => {
  assert.equal(verificationDestination(index(false)), "blockscout");
  assert.equal(verificationDestination(index(true)), "sourcify");
  assert.equal(verificationDestination(index(false, "keyed")), "sourcify");
});

test("standard JSON is reduced to what Sourcify accepts, and the contract is located", () => {
  const { kind, payload } = sourcifyVerification(body({ source: JSON.stringify({ ...input, version: "x", allowPaths: "y" }), creation_transaction: `0x${"CD".repeat(32)}` }));
  assert.equal(kind, "standard-json");
  assert.deepEqual(payload, { stdJsonInput: input, compilerVersion: "0.8.28+commit.7893614a", contractIdentifier: "src/Vault.sol:Vault", creationTransactionHash: `0x${"cd".repeat(32)}` });
  assert.equal(sourcifyVerification(body({ contract_name: "src/Other.sol:Other" })).payload.contractIdentifier, "src/Other.sol:Other");
  const vyper = { language: "Vyper", sources: { "contracts/Pool.vy": { content: "x: uint256" } } };
  assert.equal(sourcifyVerification(body({ method: "vyper-standard-input", contract_name: "Pool", source: JSON.stringify(vyper), compiler_version: "v0.4.3+commit.bff19ea2" })).payload.contractIdentifier, "contracts/Pool.vy:Pool");
});

test("malformed requests are refused before anything is sent", () => {
  const twice = JSON.stringify({ ...input, sources: { "a.sol": { content: "contract Vault {}" }, "b.sol": { content: "contract Vault is A {}" } } });
  for (const [change, message] of [
    [{ consent: false }, /Confirm/], [{ address: "0x12" }, /Confirm/], [{ method: "flattened-code" }, /Invalid verification method/], [{ compiler_version: "latest" }, /compiler/],
    [{ source: "{" }, /Invalid standard input/], [{ source: JSON.stringify({ language: "Solidity", sources: { a: { urls: ["https://x"] } } }) }, /source contents/], [{ source: "x".repeat(2 * 1024 * 1024 + 1) }, /2 MiB/],
    [{ contract_name: "" }, /verificationContractRequired/], [{ contract_name: "Missing" }, /verificationContractUnknown/], [{ contract_name: "no.sol:Vault" }, /verificationContractUnknown/],
    [{ source: twice }, /verificationContractAmbiguous/], [{ creation_transaction: "0x1" }, /verificationCreationInvalid/],
    [{ method: "solidity-metadata", source: "[]" }, /verificationMetadataInvalid/], [{ method: "solidity-metadata", source: "{" }, /verificationMetadataInvalid/],
  ]) assert.throws(() => sourcifyVerification(body(change)), message);
});

test("metadata sources are found by their hash, whatever the file is called", () => {
  const content = "contract Vault {} // é", metadata = { compiler: { version: "0.8.28" }, settings: { compilationTarget: { "src/Vault.sol": "Vault" } }, sources: { "src/Vault.sol": { keccak256: keccak256(toUtf8Bytes(content)) }, "lib/In.sol": { content: "library In {}" } } };
  const made = sourcifyVerification(body({ method: "solidity-metadata", source: JSON.stringify({ metadata, files: { "copy (1).sol": content } }) }));
  assert.equal(made.kind, "metadata"); assert.deepEqual(made.payload, { metadata, sources: { "src/Vault.sol": content, "lib/In.sol": "library In {}" } });
  assert.throws(() => sourcifyVerification(body({ method: "solidity-metadata", source: JSON.stringify({ metadata, files: { "Vault.sol": "changed" } }) })), error => error.message === "verificationSourcesMissing" && error.cause === "src/Vault.sol");
});

test("missing files are named to the visitor, and nothing is sent", async () => {
  const metadata = { compiler: { version: "0.8.28" }, settings: { compilationTarget: { "A.sol": "A" } }, sources: { "A.sol": { keccak256: "0x00" } } };
  const answer = await service({ sourcify: { verifyMetadata: async () => assert.fail("sent") } }).post(body({ method: "solidity-metadata", source: JSON.stringify({ metadata, files: {} }) }));
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.value, { ticket: null, address, status: "failed", message: "verificationSourcesMissing", detail: "A.sol", destination: "sourcify" });
});

test("a verification is followed until Sourcify decides", async t => {
  let result = { done: false }, reads = 0;
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { post, status } = service({ sourcify: { job: async id => { assert.equal(id, JOB); reads++; return result; } } });
  const sent = await post(body());
  assert.equal(sent.status, 202); assert.equal(sent.value.status, "pending"); assert.equal(sent.value.destination, "sourcify"); assert.equal(sent.value.address, address);
  assert.equal((await status(sent.value.ticket)).value.status, "pending");
  await status(sent.value.ticket); assert.equal(reads, 1, "Sourcify is not asked at every question");
  t.mock.timers.tick(2100); result = { done: true, match: "exact_match" };
  assert.deepEqual([(await status(sent.value.ticket)).value.status, (await status(sent.value.ticket)).value.message], ["verified", "verificationExactMatch"]);
  assert.equal(reads, 2);
  const failing = service({ sourcify: { job: async () => ({ done: true, match: null, code: "no_match", message: "The bytecodes don't match." }) } });
  const ticket = (await failing.post(body())).value.ticket, failed = (await failing.status(ticket)).value;
  assert.deepEqual([failed.status, failed.message, failed.detail], ["failed", "verificationNoMatch", "The bytecodes don't match."]);
  // Sourcify can also find out only while working that it already holds as good a match.
  const again = service({ sourcify: { job: async () => ({ done: true, match: null, code: "already_verified", message: "x" }) } });
  const held = (await again.status((await again.post(body())).value.ticket)).value;
  assert.deepEqual([held.status, held.message], ["verified", "verificationAlready"]);
});

test("Sourcify's refusals are told apart from its silence", async () => {
  const refusing = error => ({ sourcify: { verifyStandardJson: async () => { throw error; } } });
  const already = await service(refusing(new SourcifyRefusal(409, "already_verified", "x"))).post(body());
  assert.deepEqual([already.value.status, already.value.message], ["verified", "verificationAlready"]);
  const refused = await service(refusing(new SourcifyRefusal(400, "unsupported_compiler_version", "No such compiler"))).post(body());
  assert.deepEqual([refused.value.status, refused.value.message, refused.value.detail], ["failed", "verificationRefused", "No such compiler"]);
  const silent = await service(refusing(new SourcifyUnavailableError())).post(body());
  assert.deepEqual([silent.status, silent.value.error], [503, "verificationServiceUnavailable"]);
});

test("sources never go to a service the visitor did not agree to", async () => {
  assert.equal((await service({ closed: false }).post(body())).value.destination, "sourcify", "an index that reopened does not take what was meant for Sourcify");
  for (const value of [body({ destination: "blockscout" }), body({ destination: undefined })]) {
    const answer = await service({ sourcify: { verifyStandardJson: async () => assert.fail("sent") } }).post(value);
    assert.deepEqual([answer.status, answer.value.error], [409, "verificationDestinationChanged"]);
  }
});

test("the index still receives verifications while it is open, through the index source", async () => {
  class Socket extends EventEmitter { readyState = 1; constructor() { super(); setImmediate(() => this.emit("open")); }
    send(raw) { const frame = JSON.parse(raw); if (frame[3] === "phx_join") setImmediate(() => this.emit("message", JSON.stringify(["1", "1", frame[2], "phx_reply", { status: "ok" }]))); } close() { this.emit("close"); } }
  const asked = []; let socket;
  const open = service({ closed: false, makeSocket: () => socket = new Socket(), fetcher: async (url, init) => { asked.push([url, init.method]); return new Response("{}", { status: 200 }); } });
  const sent = await open.post(body({ destination: "blockscout", license_type: "mit" }));
  assert.equal(sent.status, 202); assert.deepEqual(asked, [[`https://index/api/v2/smart-contracts/${address}/verification/via/standard-input`, "POST"]]);
  socket.emit("message", JSON.stringify([null, null, `addresses:${address}`, "verification_result", { status: "success" }]));
  assert.equal((await open.status(sent.value.ticket)).value.status, "verified");
  const closing = service({ closed: false, makeSocket: () => new Socket(), fetcher: async () => { throw new IndexUnavailableError("challenge"); } });
  assert.deepEqual((await closing.post(body({ destination: "blockscout", license_type: "mit" }))).value, { error: "verificationDestinationChanged" });
  const broken = service({ closed: false, makeSocket: () => new Socket(), fetcher: async () => { throw new TypeError("fetch failed"); } });
  assert.deepEqual(await broken.post(body({ destination: "blockscout", license_type: "mit" })).then(({ status, value }) => [status, value]), [502, { error: "Data source unavailable" }], "a silent index is not Sourcify's fault");
  // A field to correct is named, never reported as an outage.
  for (const [field, message] of [[{ optimization_runs: "-5" }, "Invalid optimization runs"], [{ libraries: { Lib: "0x12" } }, "Invalid library addresses"], [{ evm_version: "!!" }, "Invalid EVM version"]]) {
    const refused = await service({ closed: false, makeSocket: () => new Socket(), fetcher: async () => assert.fail("sent") }).post(body({ destination: "blockscout", license_type: "mit", ...field }));
    assert.deepEqual([refused.status, refused.value.error], [400, message]);
  }
});

test("limits: origin, type, size, pace, unknown ticket", async () => {
  const { post, status } = service();
  assert.equal((await post(body(), { origin: "https://elsewhere" })).status, 403);
  assert.equal((await post(body(), { "content-type": "text/plain" })).status, 415);
  assert.equal((await post("x".repeat(3 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await post("{")).status, 400);
  for (let index = 0; index < 5; index++) await post(body());
  assert.equal((await post(body())).status, 429);
  assert.equal((await status(JOB)).status, 404);
});
