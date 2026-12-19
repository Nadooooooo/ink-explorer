import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { BINARY_NAME, PLATFORM_SPECIFIC_PACKAGE_NAME } from "@foundry-rs/anvil/const.mjs";
import solc from "solc";
import { ContractFactory, JsonRpcProvider, zeroPadValue, id } from "ethers";
import { chromium, firefox, webkit } from "playwright-core";
import { createApprovals, decodeApproval, validateApproval } from "../server/approvals.mjs";
import { walletCopy } from "../src/wallet-copy.ts";
import { revokeData, approvalAmount } from "../src/approval-data.ts";

const checks = [], check = (name, condition) => { assert(condition, name); checks.push(name); console.log(`PASS ${name}`); };
const base = process.env.BASE_URL || "http://127.0.0.1:4298";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function anvilExecutable() {
  // Own the native process so closing the test also closes its listener.
  const requireAnvil = createRequire(import.meta.resolve("@foundry-rs/anvil/package.json"));
  const name = BINARY_NAME("anvil");
  try {
    return requireAnvil.resolve(`${PLATFORM_SPECIFIC_PACKAGE_NAME("anvil")}/bin/${name}`);
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    // Foundry's postinstall puts the executable here when the optional package is absent.
    return requireAnvil.resolve(`./${name}`);
  }
}

async function startAnvil(chainId) {
  // Let the OS assign the port. Only Anvil's advertised loopback address is used.
  const child = spawn(anvilExecutable(), ["--host", "127.0.0.1", "--port", "0", "--chain-id", String(chainId), "--color", "never"],
    { stdio: ["ignore", "pipe", "ignore"] });
  const closed = new Promise(resolve => child.once("close", (code, signal) => resolve(signal || `code ${code}`)));
  const lines = createInterface({ input: child.stdout });
  const listening = new Promise(resolve => lines.on("line", line => {
    const match = /^Listening on (127\.0\.0\.1:\d+)$/.exec(line);
    if (match) resolve(`http://${match[1]}`);
  }));
  let timer, rpc;
  const failed = new Promise((_, reject) => {
    child.once("error", reject);
    closed.then(reason => reject(new Error(`Anvil exited before chain ${chainId} was ready (${reason})`)));
    timer = setTimeout(() => reject(new Error(`Timed out starting Anvil chain ${chainId}`)), 10_000);
  });
  const stop = async () => {
    rpc?.destroy();
    child.kill("SIGTERM");
    const forceStop = setTimeout(() => child.kill("SIGKILL"), 2000);
    await closed;
    clearTimeout(forceStop);
  };
  try {
    const rpcUrl = await Promise.race([listening, failed]);
    rpc = new JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true, batchMaxCount: 1 });
    const actual = await Promise.race([rpc.send("eth_chainId", []), failed]);
    assert.equal(Number(actual), chainId, "The isolated Anvil node must serve the requested chain");
    return { chainId, rpcUrl, rpc, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdout.resume();
  }
}

let evm;
let browser;
try {
  evm = await startAnvil(57073);
  let { rpc, rpcUrl } = evm;
  let signer = await rpc.getSigner(0);
  const owner = (await signer.getAddress()).toLowerCase(), spender = (await (await rpc.getSigner(1)).getAddress()).toLowerCase();
  const source = await readFile("scripts/fixtures/Approvals.sol", "utf8");
  const compiled = JSON.parse(solc.compile(JSON.stringify({ language: "Solidity", sources: { "Approvals.sol": { content: source } }, settings: { evmVersion: "paris", outputSelection: { "*": { "*": ["abi", "evm.bytecode"] } } } })));
  assert(!compiled.errors?.some(error => error.severity === "error"));
  const deployed = [];
  for (const name of ["Approval20", "Approval721", "Approval1155"]) {
    const artifact = compiled.contracts["Approvals.sol"][name];
    const contract = await new ContractFactory(artifact.abi, artifact.evm.bytecode.object, signer).deploy(); await contract.waitForDeployment(); deployed.push(contract);
  }
  let [erc20, erc721, erc1155] = deployed;
  const tokenId = "900719925474099312345";
  const approve = async () => {
    await (await erc20.approve(spender, 2n ** 256n - 1n)).wait();
    await (await erc721.approve(spender, tokenId)).wait();
    await (await erc721.setApprovalForAll(spender, true)).wait();
    await (await erc1155.setApprovalForAll(spender, true)).wait();
  };
  await approve();
  const fetcher = async (url, init) => {
    if (String(url).startsWith("https://index.invalid")) {
      const q = new URL(url).searchParams;
      const logs = await rpc.send("eth_getLogs", [{ fromBlock: `0x${Number(q.get("fromBlock")).toString(16)}`, toBlock: `0x${Number(q.get("toBlock")).toString(16)}`, topics: [q.get("topic0"), q.get("topic1")] }]);
      return Response.json({ status: logs.length ? "1" : "0", message: logs.length ? "OK" : "No logs found", result: logs });
    }
    return fetch(url, init);
  };
  const approvals = createApprovals({ chainId: 57073, localUrl: rpcUrl, publicUrl: rpcUrl, logsUrl: "https://index.invalid/api", fetcher });
  const events = await approvals.events(owner, new URLSearchParams());
  check("all ERC-20 / ERC-721 token and operator / ERC-1155 events discovered", events.complete && events.items.length === 4);
  let state = await approvals.state(owner, events.items);
  check("current state checked against the isolated canonical EVM", state.items.every(item => item.active === true) && /^0x[\da-f]{64}$/i.test(state.blockHash));
  check("ERC-1155 classified through ERC-165", state.items.some(item => item.standard === "erc1155"));
  const nft = state.items.find(item => item.kind === "erc721");
  check("NFT IDs retain precision beyond JavaScript integers", nft.tokenId === tokenId);
  const twenty = state.items.find(item => item.kind === "erc20");
  check("uint256 unlimited allowance stays exact", approvalAmount(twenty, "Unlimited", "raw") === "Unlimited");
  assert.throws(() => validateApproval({ ...nft, tokenId: (2n ** 256n).toString() }));
  assert.throws(() => decodeApproval({ address: nft.token, topics: [id("Approval(address,address,uint256)"), zeroPadValue(spender, 32), zeroPadValue(owner, 32)], data: zeroPadValue("0x01", 32), blockNumber: "0x1", logIndex: "0x0", transactionHash: `0x${"1".repeat(64)}` }, owner, 0, 10));
  checks.push("reject out-of-scope owner and oversized NFT IDs");
  for (const item of state.items) await (await signer.sendTransaction({ to: item.token, data: revokeData(item) })).wait();
  state = await approvals.state(owner, events.items);
  check("each actual revoke transaction clears its permission", state.items.every(item => item.active === false));
  check("ERC-20 revoke sets zero without changing NFT grants", await erc20.allowance(owner, spender) === 0n);
  assert.throws(() => revokeData({ ...twenty, active: null })); checks.push("unverified state cannot generate a revoke transaction");
  // Simulate a saturated index and same-block boundary; discovery must split,
  // and must refuse to certify an unsplittable block with >= 1000 events.
  const rangedCalls = [];
  const saturated = createApprovals({ chainId: 57073, localUrl: rpcUrl, publicUrl: rpcUrl, logsUrl: "https://index.invalid/api", fetcher: async (url, init) => {
    if (!String(url).startsWith("https://index.invalid")) return fetch(url, init);
    const q = new URL(url).searchParams; const from = Number(q.get("fromBlock")), to = Number(q.get("toBlock")); rangedCalls.push([from, to]);
    if (to - from > 2) return Response.json({ status: "1", message: "OK", result: Array(1000).fill({}) });
    return Response.json({ status: "0", message: "No logs found", result: [] });
  } });
  const partial = await saturated.events(owner, new URLSearchParams());
  check("saturated history returns a contiguous continuation instead of false completeness", !partial.complete && partial.next.from === partial.through + 1 && rangedCalls.length > 2);
  const unsplittable = createApprovals({ chainId: 57073, localUrl: rpcUrl, publicUrl: rpcUrl, logsUrl: "https://index.invalid/api", fetcher: async (url, init) => String(url).startsWith("https://index.invalid") ? Response.json({ status: "1", message: "OK", result: Array(1000).fill({}) }) : fetch(url, init) });
  await assert.rejects(unsplittable.events(owner, new URLSearchParams("from=1&to=1")), /approvalHistoryIncomplete/); checks.push("single saturated block produces a visible failure");
  // The index answers 429 for up to an hour after a handful of requests.
  const none = () => Response.json({ status: "0", message: "No logs found", result: [] });
  const indexed = answer => {
    const seen = []; let open = 0, peak = 0;
    const service = createApprovals({ chainId: 57073, localUrl: rpcUrl, publicUrl: rpcUrl, logsUrl: "https://index.invalid/api?apikey=kept", fetcher: async (url, init) => {
      if (!String(url).startsWith("https://index.invalid")) return fetch(url, init);
      seen.push(new URL(url)); peak = Math.max(peak, ++open);
      try { await wait(10); return await answer(seen.length); } finally { open--; }
    }, send: (res, status, body, headers) => Object.assign(res, { status, body, headers }) });
    return { ...service, seen, peak: () => peak };
  };
  const limited = reset => new Response("{}", { status: 429, headers: { "x-ratelimit-reset": String(reset) } });
  const calm = indexed(none);
  const [first, second] = await Promise.all([calm.events(owner, new URLSearchParams()), calm.events(owner.toUpperCase().replace("0X", "0x"), new URLSearchParams())]);
  await calm.events(spender, new URLSearchParams());
  check("simultaneous and repeated scans of one address share two index requests", first === second && calm.seen.length === 4);
  check("index requests run one at a time and keep the configured key", calm.peak() === 1 && calm.seen.every(url => url.searchParams.get("apikey") === "kept"));
  const brief = indexed(count => count === 1 ? limited(150) : none());
  check("a short rate limit is waited for and retried", (await brief.events(owner, new URLSearchParams())).complete && brief.seen.length === 3);
  const hour = indexed(() => limited(3_000_000)), response = {};
  const request = { method: "GET", headers: {}, socket: { remoteAddress: "127.0.0.1" } };
  await hour.handler(request, response, new URL(`http://local/api/approvals/${owner}/events`));
  check("a long rate limit answers 503 with its wait instead of a 502", response.status === 503 && response.body.error === "approvalIndexBusy" && response.body.retryAfter === 3000 && response.headers["retry-after"] === "3000");
  await hour.handler(request, response, new URL(`http://local/api/approvals/${spender}/events`));
  check("a known rate limit sends nothing more to the index", response.status === 503 && hour.seen.length === 1);
  const slow = indexed(count => { if (count === 1) throw new DOMException("late", "TimeoutError"); return none(); });
  check("one index timeout is retried", (await slow.events(owner, new URLSearchParams())).complete);
  const down = indexed(() => new Response("", { status: 500 }));
  await assert.rejects(down.events(owner, new URLSearchParams()), /Data source unavailable/);
  await assert.rejects(down.events(owner, new URLSearchParams()), /Data source unavailable/);
  check("a failed scan is never reused", down.seen.length === 2);
  {
    browser = await chromium.launch({ headless: true, executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    await page.route("**/api/approvals/**", route => route.fulfill({ status: 503, headers: { "retry-after": "2990" }, json: { error: "approvalIndexBusy", retryAfter: 2990 } }));
    await page.goto(`${base}/approvals/${owner}?lang=fr`, { waitUntil: "domcontentloaded" });
    const alert = page.locator(".approvals-page [role=alert]"), expected = walletCopy.fr.approvalIndexBusy.replace("{minutes}", "50");
    await alert.waitFor();
    check("the page names the limit and the remaining wait", await alert.textContent() === expected);
    await page.locator(".approval-toolbar button").first().click();
    await wait(300);
    check("retrying during the pause keeps the same explanation", await alert.textContent() === expected);
    check("the pause does not block the rest of the site", await page.evaluate(async () => (await fetch("/api/overview")).ok));
    await browser.close(); browser = undefined;
  }
  for (const [engine, locale, width, prefix, testChain] of [
    [chromium, "fr", 390, "", 57073], [firefox, "en", 1440, "", 57073], [webkit, "ar", 320, "", 57073],
    [chromium, "fr", 390, "/testnet", 763373], [firefox, "en", 1440, "/testnet", 763373], [webkit, "ar", 320, "/testnet", 763373],
  ]) {
    if (evm.chainId !== testChain) {
      await evm.stop();
      evm = await startAnvil(testChain);
      ({ rpc, rpcUrl } = evm);
      signer = await rpc.getSigner(0);
      const fresh = [];
      for (const name of ["Approval20", "Approval721", "Approval1155"]) {
        const artifact = compiled.contracts["Approvals.sol"][name];
        const contract = await new ContractFactory(artifact.abi, artifact.evm.bytecode.object, signer).deploy(); await contract.waitForDeployment(); fresh.push(contract);
      }
      [erc20, erc721, erc1155] = fresh;
    }
    const networkApprovals = createApprovals({ chainId: testChain, localUrl: rpcUrl, publicUrl: rpcUrl, logsUrl: "https://index.invalid/api", fetcher });
    await approve();
    browser = await engine.launch({ headless: true, ...(engine === chromium ? { executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] } : {}) });
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    const runtime = [], sent = [];
    let holdEstimate = false, releaseEstimate;
    // These synthetic lifecycle signals isolate races; the dedicated lifecycle
    // suite proves actual browser cache entry and restoration.
    const restoreSignal = () => page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    page.on("pageerror", error => runtime.push(error.message));
    await page.exposeFunction("approvalTestRequest", async request => {
      if (request.method === "eth_requestAccounts" || request.method === "eth_accounts") return [owner];
      if (request.method === "eth_chainId") return `0x${testChain.toString(16)}`;
      if (request.method === "eth_sendTransaction") {
        sent.push(request.params[0]);
        check(`${engine.name()} ${testChain}: wallet receives zero-value transaction on correct chain`, request.params[0].value === "0x0" && Number(request.params[0].chainId) === testChain);
        const { chainId, ...tx } = request.params[0]; return rpc.send("eth_sendTransaction", [tx]);
      }
      throw new Error("Unexpected wallet method");
    });
    await page.addInitScript(() => {
      const listeners = {};
      window.ethereum = { request: args => args.method === "eth_sendTransaction" && window.approvalTestReject ? Promise.reject(Object.assign(new Error("Rejected"), { code: 4001 })) : window.approvalTestRequest(args), on: (name, listener) => { (listeners[name] ||= []).push(listener); }, removeListener: (name, listener) => { listeners[name] = (listeners[name] || []).filter(value => value !== listener); } };
      window.approvalTestEvent = (name, value) => listeners[name]?.forEach(listener => listener(value));
    });
    await page.route("**/api/approvals/**", async route => {
      const request = route.request(), url = new URL(request.url());
      const result = url.pathname.endsWith("/events") ? await networkApprovals.events(owner, url.searchParams) : await networkApprovals.state(owner, request.postDataJSON().items);
      await route.fulfill({ json: result });
    });
    await page.route("**/api/contract-rpc", async route => {
      const { method, params } = route.request().postDataJSON();
      assert(["eth_call", "eth_estimateGas", "eth_getTransactionReceipt"].includes(method));
      try {
        const result = await rpc.send(method, params);
        if (method === "eth_estimateGas" && holdEstimate) {
          holdEstimate = false;
          await new Promise(resolve => { releaseEstimate = resolve; });
        }
        await route.fulfill({ json: { result, chainId: testChain, source: "local" } });
      }
      catch (error) { await route.fulfill({ status: 502, json: { error: error.message } }); }
    });
    await page.goto(`${base}${prefix}/approvals/${owner}?lang=${locale}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.querySelectorAll(".approval-card").length === 4);
    check(`${engine.name()} ${testChain}: four native permission cards render at ${width}px`, await page.locator(".approval-card").count() === 4);
    check(`${engine.name()} ${testChain}: disconnected wallet cannot revoke`, await page.locator(".approval-action > button:disabled").count() === 4);
    check(`${engine.name()} ${testChain}: token amount label is localized`, await page.locator(".approval-card").filter({ has: page.locator("strong", { hasText: "TEST" }) }).locator("dt").last().textContent() === walletCopy[locale].approvalAmount);
    await page.locator(".contract-wallet button.primary-action").click();
    await page.waitForFunction(() => document.querySelectorAll(".approval-action > button:not(:disabled)").length === 4);
    const card = page.locator(".approval-card").filter({ has: page.locator("strong", { hasText: "TEST" }) });
    await card.locator(".approval-action > button").click();
    await card.locator(".transaction-review").waitFor();
    check(`${engine.name()} ${testChain}: simulation does not broadcast`, sent.length === 0);
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false })));
    check(`${engine.name()} ${testChain}: ordinary pageshow preserves revoke preparation`, await card.locator(".transaction-review").count() === 1);
    await restoreSignal();
    await card.locator(".transaction-review").waitFor({ state: "detached" });
    check(`${engine.name()} ${testChain}: cached restoration invalidates revoke preparation and keeps wallet connected`,
      await page.locator(".approval-action > button:not(:disabled)").count() === 4 && sent.length === 0);
    holdEstimate = true;
    await card.locator(".approval-action > button").click();
    for (let attempt = 0; !releaseEstimate && attempt < 100; attempt++) await wait(20);
    assert(releaseEstimate, "Delayed revoke gas estimate reached the isolated EVM");
    await restoreSignal();
    const lateEstimate = page.waitForResponse(response => response.url().endsWith("/api/contract-rpc") && response.request().postDataJSON()?.method === "eth_estimateGas");
    releaseEstimate();
    await (await lateEstimate).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check(`${engine.name()} ${testChain}: pre-restoration RPC completion cannot revive revoke preparation`, await card.locator(".transaction-review").count() === 0 && sent.length === 0);
    await card.locator(".approval-action > button").click();
    await card.locator(".transaction-review").waitFor();
    check(`${engine.name()} ${testChain}: fresh revoke simulation remains available after restoration`, sent.length === 0);
    await page.evaluate(() => window.approvalTestEvent("accountsChanged", ["0x1111111111111111111111111111111111111111"]));
    await page.waitForFunction(() => !document.querySelector(".transaction-review"));
    check(`${engine.name()} ${testChain}: changing wallet invalidates a prepared revoke`, sent.length === 0);
    await page.locator(".contract-wallet button.primary-action").click();
    await card.locator(".approval-action > button").click();
    await page.evaluate(() => window.approvalTestReject = true);
    await card.locator(".transaction-review button").first().click();
    await card.locator("[role=alert]").waitFor();
    check(`${engine.name()} ${testChain}: rejected confirmation never broadcasts`, sent.length === 0);
    await page.evaluate(() => window.approvalTestReject = false);
    await card.locator(".transaction-review button").first().click();
    await page.waitForFunction(() => document.querySelectorAll(".approval-card").length === 3, undefined, { timeout: 20000 });
    check(`${engine.name()} ${testChain}: confirmed revoke refreshes actual state`, await erc20.allowance(owner, spender) === 0n && sent.length === 1);
    check(`${engine.name()} ${testChain}: confirmation hash remains visible after filtering the revoked row`, await page.locator(".approval-submissions a").count() === 1);
    const submissionLink = await page.locator(".approval-submissions a").getAttribute("href");
    const submissionText = await page.locator(".approval-submissions").textContent();
    await restoreSignal();
    check(`${engine.name()} ${testChain}: cached restoration preserves revoke hash and receipt status`,
      await page.locator(".approval-submissions a").getAttribute("href") === submissionLink && await page.locator(".approval-submissions").textContent() === submissionText && sent.length === 1);
    check(`${engine.name()} ${testChain}: remaining NFTs stay authorized`, await erc721.isApprovedForAll(owner, spender) && await erc1155.isApprovedForAll(owner, spender));
    check(`${engine.name()} ${testChain}: no overflow or runtime errors`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1) && runtime.length === 0);
    // Native connections remain usable without a configured external relay.
    await page.locator(".contract-wallet button").last().click();
    const config = await (await fetch(`${base}${prefix}/api/wallet/config`)).json();
    const qr = page.locator(".contract-wallet button").filter({ hasText: "WalletConnect" });
    if (!/^[\da-f]{32}$/i.test(config.projectId || "")) {
      check(`${engine.name()} ${testChain}: unconfigured external connection is not offered`, await qr.count() === 0);
    } else {
    await qr.click();
    const walletResult = await Promise.race([
      page.locator(".wallet-qr-dialog[open] svg").waitFor({timeout:20000}).then(() => "qr"),
      page.locator(".wallet-connection [role=alert]").waitFor({timeout:20000}).then(() => "error"),
    ]);
    if (walletResult === "error") check(`${engine.name()} ${testChain}: unconfigured SDK reports the expected localized setup error`, (await page.locator(".wallet-connection [role=alert]").textContent()).trim() === walletCopy[locale].walletConnectUnconfigured);
    if (walletResult === "qr") {
      check(`${engine.name()} ${testChain}: actual SDK pairing URI renders a QR`, await page.locator(".wallet-qr-dialog svg").count() === 1);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".wallet-qr-dialog[open]"));
    }
    }
    check(`${engine.name()} ${testChain}: native wallet or optional QR remains retryable`, await page.locator(".contract-wallet button:disabled").count() === 0);
    await browser.close(); browser = undefined;
  }
} finally {
  try {
    await browser?.close();
  } finally {
    await evm?.stop();
    await mkdir("reports/approvals", { recursive: true }); await writeFile("reports/approvals/results.json", JSON.stringify({ checks, publicTransactions: 0 }, null, 2));
  }
}
