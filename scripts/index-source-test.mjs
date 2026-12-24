import assert from "node:assert/strict";
import { test } from "node:test";
import { createIndexSource, IndexUnavailableError, indexCost } from "../server/index-source.mjs";

const instance = "https://explorer.example/api/v2";
const response = (status, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: new Headers(headers) });
const source = (env = {}, extra = {}) => {
  const clock = { at: Date.UTC(2026, 11, 23, 8) };
  const made = createIndexSource({ chainId: 57073, instanceApi: instance, env, now: () => clock.at, read: () => { throw new Error("no file"); }, watch: false, wait: async ms => { clock.at += ms; }, log: () => {}, ...extra });
  return { made, clock };
};

test("without a key the instance is asked, keyless, and only its own addresses are owned", () => {
  const { made } = source();
  assert.equal(made.owns(`${instance}/blocks`), true);
  assert.equal(made.owns("https://explorer.example/api?module=logs"), true);
  assert.equal(made.owns("https://explorer.example/stats-service/api/v1/counters"), false);
  assert.equal(made.owns("https://explorer.example/api/v2x/blocks"), false);
  assert.equal(made.route(`${instance}/blocks?a=1`), `${instance}/blocks?a=1`);
  assert.deepEqual(made.headers(`${instance}/blocks`), {});
  assert.deepEqual(made.status(), { mode: "instance", state: "unknown", reason: null, since: null, credits: null });
});

test("with a key the keyed API is asked and the key never appears in the address or the status", () => {
  const { made } = source({ BLOCKSCOUT_API_KEY: "proapi_abcdefgh12345678" });
  assert.equal(made.route(`${instance}/addresses/0x1?x=1`), "https://api.blockscout.com/57073/api/v2/addresses/0x1?x=1");
  assert.equal(made.route("https://explorer.example/api?module=logs&action=getLogs"), "https://api.blockscout.com/57073/api?module=logs&action=getLogs");
  assert.equal(made.route("https://other.example/api/v2/blocks"), "https://other.example/api/v2/blocks");
  assert.deepEqual(made.headers(`${instance}/blocks`), { authorization: "Bearer proapi_abcdefgh12345678" });
  assert.deepEqual(made.headers("https://other.example/x"), {});
  assert.equal(JSON.stringify(made.status()).includes("proapi_"), false);
  assert.equal(made.status().mode, "keyed");
});

test("a malformed key is ignored", () => {
  const { made } = source({ BLOCKSCOUT_API_KEY: "not a key" });
  assert.equal(made.status().mode, "instance");
});

test("a browser challenge closes the source; one probe a minute still goes out; an answer opens it", async () => {
  const { made, clock } = source();
  const url = `${instance}/tokens`;
  await made.admit(url);
  made.observe(url, response(403, { "cf-mitigated": "challenge", "content-type": "text/html" }));
  assert.equal(made.closed(), true);
  assert.equal(made.status().reason, "challenge");
  assert.equal(made.usable(url), false);
  await assert.rejects(made.admit(url), error => error instanceof IndexUnavailableError && error.reason === "challenge");
  const since = made.status().since;
  // Closed stays closed however long nobody asks: only an answer opens it.
  clock.at += 3 * 60 * 60000;
  assert.equal(made.status().state, "closed");
  assert.equal(made.status().since, since);
  await made.admit(url); // the probe of this minute
  await assert.rejects(made.admit(url), error => error.reason === "challenge");
  made.observe(url, response(403, { "cf-mitigated": "challenge" }));
  assert.equal(made.status().since, since);
  clock.at += 61000;
  await made.admit(url);
  made.observe(url, response(200));
  assert.equal(made.closed(), false);
  assert.equal(made.status().state, "open");
  assert.equal(made.status().since, null);
  clock.at += 10 * 60000;
  assert.equal(made.usable(url), true);
});

test("a server error neither opens nor closes the source", () => {
  const { made } = source();
  made.observe(`${instance}/x`, response(500));
  assert.equal(made.status().state, "unknown");
  made.observe(`${instance}/x`, response(403, { "cf-mitigated": "challenge" }));
  made.observe(`${instance}/x`, response(502));
  assert.equal(made.status().state, "closed");
});

test("a JSON 403 or a 404 is an answer, not a closed source", () => {
  const { made } = source();
  made.observe(`${instance}/x`, response(403, { "content-type": "application/json" }));
  assert.equal(made.closed(), false);
  made.observe(`${instance}/x`, response(404));
  assert.equal(made.status().state, "open");
});

test("credits: optional calls stop at the reserve, every call stops when a call cannot be paid, until midnight UTC", async () => {
  const { made, clock } = source({ BLOCKSCOUT_API_KEY: "proapi_abcdefgh12345678", BLOCKSCOUT_RESERVE: "1000" });
  const url = `${instance}/addresses/0x1/transactions`;
  made.observe(url, response(200, { "x-credits-remaining": "900" }));
  assert.equal(made.usable(url), true);
  assert.equal(made.usable(url, { optional: true }), false);
  await assert.rejects(made.admit(url, { optional: true }), error => error.reason === "credits");
  made.observe(url, response(200, { "x-credits-remaining": "10" }));
  assert.equal(made.usable(url), false);
  assert.equal(made.status().reason, "credits");
  await assert.rejects(made.admit(url), error => error.reason === "credits");
  clock.at = Date.UTC(2026, 11, 24, 0, 0, 1);
  assert.equal(made.usable(url), true);
  assert.equal(made.status().reason, null);
  await made.admit(url);
});

test("a refused key closes the source with its own reason", () => {
  const { made } = source({ BLOCKSCOUT_API_KEY: "proapi_abcdefgh12345678" });
  made.observe(`${instance}/x`, response(401));
  assert.equal(made.status().reason, "key");
  const other = source().made;
  other.observe(`${instance}/x`, response(402));
  assert.equal(other.status().reason, "key");
});

test("keyed calls are paced and a long queue is refused instead of waiting", async () => {
  const { made, clock } = source({ BLOCKSCOUT_API_KEY: "proapi_abcdefgh12345678", BLOCKSCOUT_RPS: "4" }, { wait: async () => {} });
  const url = `${instance}/x`;
  const start = clock.at;
  for (let i = 0; i < 11; i++) await made.admit(url);
  await assert.rejects(made.admit(url), error => error.reason === "busy");
  clock.at = start + 5000;
  await made.admit(url);
});

test("INK_INDEX=off never asks", async () => {
  const { made } = source({ INK_INDEX: "off" });
  assert.equal(made.usable(`${instance}/x`), false);
  await assert.rejects(made.admit(`${instance}/x`), error => error.reason === "off");
  assert.equal(made.status().state, "off");
  assert.equal(made.usable("https://other.example/"), true);
});

test("the key file is read when no key is in the environment", () => {
  const { made } = source({ BLOCKSCOUT_API_KEY_FILE: "/k" }, { read: file => { assert.equal(file, "/k"); return "proapi_filekey_12345678\n"; } });
  assert.equal(made.status().mode, "keyed");
});

test("costs follow the published table", () => {
  assert.equal(indexCost("https://h/api/v2/blocks"), 20);
  assert.equal(indexCost("https://h/api/v2/tokens?type=ERC-20"), 30);
  assert.equal(indexCost("https://h/api/v2/tokens/0x" + "a".repeat(40)), 20);
  assert.equal(indexCost("https://h/api/v2/advanced-filters?x=1"), 50);
  assert.equal(indexCost("https://h/api/v2/addresses/0x" + "a".repeat(40) + "/internal-transactions"), 40);
});

test("nobody has asked since the start: one question tells the state, once a minute at most", async () => {
  const asked = [];
  let answer = response(403, { "cf-mitigated": "challenge", "content-type": "text/html" });
  const { made, clock } = source({}, { fetcher: async url => { asked.push(url); return answer; } });
  assert.equal(made.status().state, "unknown");
  await Promise.all([made.probe(), made.probe()]);
  assert.deepEqual(asked, [`${instance}/stats`], "one question, whoever asks at the same time");
  assert.deepEqual([made.status().state, made.status().reason], ["closed", "challenge"]);
  await made.probe();
  assert.equal(asked.length, 1, "not again within the minute");
  clock.at += 61000; answer = response(200);
  await made.probe();
  assert.equal(made.status().state, "open");
  clock.at += 10 * 60000;
  await made.probe();
  assert.equal(asked.length, 2, "an open source is not probed");
});

test("a source that is switched off or cannot be reached is never reported as answering", async () => {
  const off = source({ INK_INDEX: "off" }, { fetcher: async () => { throw new Error("must not be asked"); } });
  await off.made.probe();
  assert.equal(off.made.status().state, "off");
  const unreachable = source({}, { fetcher: async () => { throw new TypeError("fetch failed"); } });
  await unreachable.made.probe();
  assert.equal(unreachable.made.status().state, "unknown");
});
