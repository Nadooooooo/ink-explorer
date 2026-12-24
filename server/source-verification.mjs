// Submits contract sources for verification, to one of two public services.
//
// Blockscout (the index's own instance) while it answers without a key: it is the service this form
// has always used. Otherwise Sourcify. The keyed Blockscout API is not used for this: results arrive on
// a websocket of the instance, which is closed to programs. The form says where a source goes, and the
// visitor's consent is for that service only: when Blockscout closes meanwhile, the request is refused, not redirected.
import { randomUUID } from "node:crypto";
import { keccak256, toUtf8Bytes } from "ethers";
import { WebSocket } from "ws";
import { clientAddress } from "./client-address.mjs";
import { isAddress, isHash } from "./chain-values.mjs";
import { IndexUnavailableError } from "./index-source.mjs";
import { forgetUnknown, SourcifyRefusal, SourcifyUnavailableError } from "./sourcify.mjs";


/** "blockscout" or "sourcify": where a verification submitted now is sent. */
export const verificationDestination = (indexSource) =>
  indexSource && (indexSource.status().mode === "keyed" || indexSource.closed())
    ? "sourcify"
    : "blockscout";

/** Refusals a visitor can act on. The message is a key the page translates. */
class VerificationInputError extends Error {}
const refuse = (key) => {
  throw new VerificationInputError(key);
};
const plainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Sourcify names a contract "path/File.sol:Name". A bare name is enough when one file only declares it.
function contractIdentifier(name, sources) {
  const wanted = (name || "").trim();
  const split = wanted.lastIndexOf(":");
  if (split > 0) {
    if (!Object.hasOwn(sources, wanted.slice(0, split)) || !wanted.slice(split + 1))
      refuse("verificationContractUnknown");
    return wanted;
  }
  if (!/^[A-Za-z_$][\w$]{0,249}$/.test(wanted)) refuse("verificationContractRequired");
  const declares = new RegExp(`\\b(?:contract|library)\\s+${wanted.replaceAll("$", "\\$")}(?![\\w$])`);
  const files = Object.keys(sources).filter(
    (file) =>
      declares.test(sources[file].content) ||
      // A Vyper contract has the name of its file.
      (/\.vyi?$/.test(file) && file.split("/").at(-1).replace(/\.vyi?$/, "") === wanted),
  );
  if (files.length !== 1)
    refuse(files.length ? "verificationContractAmbiguous" : "verificationContractUnknown");
  return `${files[0]}:${wanted}`;
}

// The metadata file lists each source by its path and hash: files are matched by content, so their
// names on the visitor's computer do not matter.
function metadataSources(metadata, files, address) {
  const byHash = new Map(
    Object.values(files).map((content) => [keccak256(toUtf8Bytes(content)), content]),
  );
  const missing = [];
  const sources = {};
  for (const [file, source] of Object.entries(metadata.sources)) {
    const content =
      typeof source?.content === "string"
        ? source.content
        : byHash.get(String(source?.keccak256).toLowerCase());
    if (content === undefined) missing.push(file);
    else sources[file] = content;
  }
  if (missing.length)
    throw Object.assign(
      new VerificationInputError("verificationSourcesMissing", { cause: missing.slice(0, 20).join(", ").slice(0, 1000) }),
      { address: address.toLowerCase() },
    );
  return sources;
}

/** Checks a request for Sourcify and turns it into `{ kind, payload }`. */
export function sourcifyVerification(value) {
  if (!value || value.consent !== true || !isAddress(value.address))
    throw new Error("Confirm source publication and provide a valid contract address");
  const method = value.method || "standard-input";
  const creation = value.creation_transaction || "";
  if (creation && !isHash(creation))
    refuse("verificationCreationInvalid");
  const creationTransactionHash = creation ? { creationTransactionHash: creation.toLowerCase() } : {};
  if (method === "solidity-metadata") {
    if (typeof value.source !== "string" || Buffer.byteLength(value.source) > 2 * 1024 * 1024)
      throw new Error("Standard input exceeds 2 MiB");
    let input;
    try {
      input = JSON.parse(value.source);
    } catch {
      refuse("verificationMetadataInvalid");
    }
    const { metadata, files = {} } = input || {};
    if (
      !plainObject(metadata) ||
      !plainObject(metadata.compiler) ||
      !plainObject(metadata.settings?.compilationTarget) ||
      !plainObject(metadata.sources) ||
      !Object.keys(metadata.sources).length ||
      !plainObject(files) ||
      Object.values(files).some((content) => typeof content !== "string")
    )
      refuse("verificationMetadataInvalid");
    return {
      kind: "metadata",
      payload: { metadata, sources: metadataSources(metadata, files, value.address), ...creationTransactionHash },
    };
  }
  if (!["standard-input", "vyper-standard-input"].includes(method))
    throw new Error("Invalid verification method");
  // Same limits and checks as for the index; the license is not something Sourcify asks.
  validateVerification({ ...value, license_type: "none" });
  const input = JSON.parse(value.source);
  // Sourcify refuses any other top-level field.
  const stdJsonInput = Object.fromEntries(
    ["language", "sources", "settings", "storage_layout_overrides"]
      .filter((key) => input[key] !== undefined)
      .map((key) => [key, input[key]]),
  );
  return {
    kind: "standard-json",
    payload: {
      stdJsonInput,
      compilerVersion: value.compiler_version.replace(/^v/, ""),
      contractIdentifier: contractIdentifier(value.contract_name, input.sources),
      ...creationTransactionHash,
    },
  };
}
export function validateVerification(value) {
  if (
    !value ||
    value.consent !== true ||
    !isAddress(value.address)
  )
    throw new Error(
      "Confirm source publication and provide a valid contract address",
    );
  const method = value.method || "standard-input";
  if (
    ![
      "standard-input",
      "vyper-standard-input",
      "flattened-code",
      "vyper-code",
      "multi-part",
      "vyper-multi-part",
      "sourcify",
    ].includes(method)
  )
    throw new Error("Invalid verification method");
  if (method === "sourcify") return { ...value, method };
  if (
    typeof value.compiler_version !== "string" ||
    !/^v\d+\.\d+\.\d+[a-zA-Z0-9.+-]{0,100}$/.test(value.compiler_version)
  )
    throw new Error("Select a compiler version");
  if (
    typeof value.source !== "string" ||
    Buffer.byteLength(value.source) > 2 * 1024 * 1024
  )
    throw new Error("Standard input exceeds 2 MiB");
  let input;
  if (
    [
      "standard-input",
      "vyper-standard-input",
      "multi-part",
      "vyper-multi-part",
    ].includes(method)
  ) {
    try {
      input = JSON.parse(value.source);
    } catch {
      throw new Error("Invalid standard input JSON");
    }
    if (
      !["Solidity", "Vyper", "Yul"].includes(input?.language) ||
      !input.sources ||
      typeof input.sources !== "object" ||
      Array.isArray(input.sources) ||
      !Object.keys(input.sources).length
    )
      throw new Error(
        "Standard input must include a language and source files",
      );
    for (const [name, source] of Object.entries(input.sources)) {
      if (
        !name ||
        name.length > 250 ||
        !source ||
        typeof source.content !== "string" ||
        source.urls
      )
        throw new Error(
          "Include source contents instead of remote source URLs",
        );
    }
  } else if (!value.source.trim())
    throw new Error("Include contract source code");
  if (
    value.contract_name != null &&
    (typeof value.contract_name !== "string" ||
      value.contract_name.length > 250)
  )
    throw new Error("Invalid contract name");
  if (
    value.constructor_args != null &&
    (typeof value.constructor_args !== "string" ||
      !/^(?:0x)?[\da-f]*$/i.test(value.constructor_args) ||
      value.constructor_args.length > 20000)
  )
    throw new Error("Invalid constructor arguments");
  if (
    typeof value.license_type !== "string" ||
    !/^[a-z0-9_]{1,40}$/.test(value.license_type)
  )
    throw new Error("Select a license");
  if (
    value.optimization_runs != null &&
    (!Number.isSafeInteger(Number(value.optimization_runs)) ||
      Number(value.optimization_runs) < 0 ||
      Number(value.optimization_runs) > 1000000000)
  )
    throw new Error("Invalid optimization runs");
  if (
    value.evm_version != null &&
    !/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(value.evm_version)
  )
    throw new Error("Invalid EVM version");
  if (
    value.libraries != null &&
    (typeof value.libraries !== "object" ||
      Array.isArray(value.libraries) ||
      Object.entries(value.libraries).some(
        ([name, address]) =>
          !name || name.length > 250 || !isAddress(address),
      ))
  )
    throw new Error("Invalid library addresses");
  return {
    ...value,
    method:
      method === "standard-input" && input?.language === "Vyper"
        ? "vyper-standard-input"
        : method,
  };
}

export function verificationPayload(value) {
  const common = {
    compiler_version: value.compiler_version,
    license_type: value.license_type,
    contract_name: value.contract_name || "",
    autodetect_constructor_args: value.autodetect_constructor_args !== false,
    constructor_args: value.constructor_args || "",
  };
  if (value.method === "sourcify")
    return { body: "{}", headers: { "content-type": "application/json" } };
  if (["flattened-code", "vyper-code"].includes(value.method))
    return {
      body: JSON.stringify({
        ...common,
        source_code: value.source,
        evm_version: value.evm_version || "default",
        is_optimization_enabled: value.is_optimization_enabled === true,
        optimization_runs: Number(value.optimization_runs ?? 200),
        is_yul_contract: value.is_yul_contract === true,
        libraries: value.libraries || {},
      }),
      headers: { "content-type": "application/json" },
    };
  const form = new FormData();
  for (const [key, data] of Object.entries(common)) form.set(key, String(data));
  if (["multi-part", "vyper-multi-part"].includes(value.method)) {
    form.set("evm_version", value.evm_version || "default");
    form.set(
      "is_optimization_enabled",
      String(value.is_optimization_enabled === true),
    );
    form.set("optimization_runs", String(value.optimization_runs ?? 200));
    form.set("libraries", JSON.stringify(value.libraries || {}));
    Object.entries(JSON.parse(value.source).sources).forEach(
      ([name, source], index) =>
        form.set(
          `files[${index}]`,
          new Blob([source.content], { type: "text/plain" }),
          name,
        ),
    );
  } else
    form.set(
      "files[0]",
      new Blob([value.source], { type: "application/json" }),
      "input.json",
    );
  return { body: form };
}

export function createSourceVerification({
  api,
  socketOrigin,
  browserOrigin,
  send,
  makeSocket = (url) => new WebSocket(url),
  indexSource,
  chainId,
  sourcify,
  reportFailure = () => {},
}) {
  const jobs = new Map(),
    limits = new Map();
  const askIndex = indexSource ? indexSource.fetch : (...args) => fetch(...args);
  const clean = () => {
    const now = Date.now();
    for (const [id, job] of jobs)
      if (job.expires < now) {
        job.socket?.close();
        jobs.delete(id);
      }
    for (const [ip, rate] of limits) if (rate.until < now) limits.delete(ip);
  };
  const publicJob = (job) => ({
    ticket: job.ticket,
    address: job.address,
    status: job.status,
    message: job.message || "",
    ...(job.detail ? { detail: job.detail } : {}),
    destination: job.destination,
  });
  const verified = (job) => {
    job.status = "verified";
    // The page of this contract must not keep the "not on Sourcify" it may have shown before.
    forgetUnknown(chainId, job.address);
  };
  // Sourcify has no push channel: its job is read when the visitor's page asks, two seconds apart at least.
  const refresh = async (job) => {
    if (job.status !== "pending" || !job.remoteId) return;
    if (!job.reading && Date.now() - (job.readAt || 0) >= 2000) {
      job.readAt = Date.now();
      job.reading = sourcify
        .job(job.remoteId)
        .then((result) => {
          if (!result.done) return;
          if (result.match) {
            verified(job);
            job.message = result.match === "exact_match" ? "verificationExactMatch" : "verificationMatch";
          } else if (result.code === "already_verified") {
            verified(job);
            job.message = "verificationAlready";
          } else {
            job.status = "failed";
            job.message = result.code === "no_match" ? "verificationNoMatch" : "verificationRefused";
            job.detail = result.message || result.code || "";
          }
        })
        .catch(() => {}) // still pending for the visitor; the next question asks again
        .finally(() => {
          job.reading = undefined;
        });
    }
    await job.reading;
  };
  async function submitToSourcify(value, res) {
    const request = sourcifyVerification(value);
    const job = {
      ticket: randomUUID(),
      address: value.address.toLowerCase(),
      status: "pending",
      destination: "sourcify",
      expires: Date.now() + 15 * 60000,
    };
    try {
      job.remoteId = await (request.kind === "metadata"
        ? sourcify.verifyMetadata(job.address, request.payload)
        : sourcify.verifyStandardJson(job.address, request.payload));
    } catch (error) {
      if (!(error instanceof SourcifyRefusal)) throw error;
      if (error.status === 409) {
        verified(job);
        job.message = "verificationAlready";
      } else Object.assign(job, { status: "failed", message: "verificationRefused", detail: error.message });
    }
    jobs.set(job.ticket, job);
    return send(res, 202, publicJob(job));
  }
  return async function handle(req, res, pathname) {
    clean();
    if (
      req.method === "GET" &&
      /^\/api\/verification\/status\/[\da-f-]{36}$/.test(pathname)
    ) {
      const job = jobs.get(pathname.split("/").at(-1));
      if (job) await refresh(job);
      return send(
        res,
        job ? 200 : 404,
        job
          ? publicJob(job)
          : {
              error: "Verification session expired; check the contract source",
            },
      );
    }
    if (req.method !== "POST" || pathname !== "/api/verification/submit")
      return send(res, 405, { error: "Method not allowed" });
    let originAllowed = true;
    try {
      if (
        req.headers.origin &&
        req.headers.origin !== browserOrigin &&
        new URL(req.headers.origin).host !== req.headers.host
      )
        originAllowed = false;
    } catch {
      originAllowed = false;
    }
    if (!originAllowed)
      return send(res, 403, {
        error: "Cross-origin verification is not allowed",
      });
    const ip = clientAddress(req),
      rate = limits.get(ip) || { until: Date.now() + 60000, count: 0 };
    if (
      ++rate.count > 5 ||
      jobs.size >= 100 ||
      (limits.size >= 1000 && !limits.has(ip))
    )
      return send(res, 429, {
        error: "Too many verification requests; retry later",
      });
    limits.set(ip, rate);
    let job;
    try {
      if (
        !String(req.headers["content-type"] || "").startsWith(
          "application/json",
        )
      )
        return send(res, 415, { error: "JSON input required" });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 3 * 1024 * 1024)
          return send(res, 413, {
            error: "Verification request exceeds 3 MiB",
          });
        chunks.push(chunk);
      }
      const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      // Sourcify is open whatever the index does: a visitor who agreed to it is never turned away
      // because the index came back while the form was being filled in.
      if (request?.destination === "sourcify") return await submitToSourcify(request, res);
      // Requests written before Sourcify was an option name no destination: they meant Blockscout.
      if (verificationDestination(indexSource) !== "blockscout")
        return send(res, 409, { error: "verificationDestinationChanged" });
      const value = validateVerification(request);
      const ticket = randomUUID();
      job = {
        ticket,
        address: value.address.toLowerCase(),
        status: "pending",
        destination: "blockscout",
        expires: Date.now() + 15 * 60000,
      };
      jobs.set(ticket, job);
      const wsUrl = new URL("/socket/websocket?vsn=2.0.0", socketOrigin);
      wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
      const socket = makeSocket(wsUrl.href),
        topic = `addresses:${job.address}`;
      job.socket = socket;
      let finishJoin;
      const joined = new Promise((resolve) => {
        finishJoin = resolve;
      });
      let heartbeat;
      const stop = () => {
        clearInterval(heartbeat);
        socket.close();
      };
      socket.on("open", () => {
        socket.send(JSON.stringify(["1", "1", topic, "phx_join", {}]));
        heartbeat = setInterval(() => {
          if (socket.readyState === 1)
            socket.send(
              JSON.stringify([
                null,
                String(Date.now()),
                "phoenix",
                "heartbeat",
                {},
              ]),
            );
        }, 25000);
        heartbeat.unref?.();
      });
      socket.on("message", (raw) => {
        try {
          const frame = JSON.parse(raw.toString());
          if (frame[3] === "phx_reply" && frame[2] === topic)
            finishJoin(frame[4]?.status === "ok");
          if (frame[3] === "verification_result" && frame[2] === topic) {
            const result = frame[4];
            if (!["error", "ok", "success"].includes(result?.status)) return;
            if (result.status === "error") job.status = "failed";
            else verified(job);
            job.message =
              job.status === "failed"
                ? Object.values(result.errors || {})
                    .flat()
                    .join(" · ")
                    .slice(0, 2000)
                : "Contract source verified";
            stop();
          }
        } catch {
          /* ignore unrelated upstream frames */
        }
      });
      socket.on("error", () => {
        job.message =
          "Live verification status unavailable; check the contract source";
        finishJoin(false);
        stop();
      });
      socket.on("close", () => clearInterval(heartbeat));
      const joinTimeout = setTimeout(() => finishJoin(false), 3000);
      await joined;
      clearTimeout(joinTimeout);
      const response = await askIndex(
        `${api}/smart-contracts/${job.address}/verification/via/${value.method}`,
        {
          method: "POST",
          ...verificationPayload(value),
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok) {
        const body = await response.text();
        job.status = "failed";
        job.message = `Verification service (${response.status}): ${body.slice(0, 1500)}`;
        stop();
        return send(res, response.status < 500 ? 400 : 502, {
          error: job.message,
        });
      }
      const stopTimer = setTimeout(() => {
        if (job.status === "pending")
          job.message =
            "Verification is still pending; check the contract source";
        stop();
      }, 120000);
      stopTimer.unref?.();
      return send(res, 202, publicJob(job));
    } catch (error) {
      if (job) {
        job.status = "failed";
        job.socket?.close();
      }
      if (error instanceof VerificationInputError)
        // Missing files are named: a finished, failed verification carries them to the form.
        return error.cause
          ? send(res, 200, { ticket: null, address: error.address, status: "failed", message: error.message, detail: error.cause, destination: "sourcify" })
          : send(res, 400, { error: error.message });
      if (error instanceof SourcifyUnavailableError)
        return send(res, 503, { error: "verificationServiceUnavailable" });
      // The index closed between the form and this request: the form must be read again.
      if (error instanceof IndexUnavailableError)
        return send(res, 409, { error: "verificationDestinationChanged" });
      // Refusals say what to correct in the form. Any other message is about our own connections.
      if (
        error instanceof SyntaxError ||
        /input|source|compiler|contract|constructor|license|publication|verification method|optimization|library|EVM version/i.test(
          error.message,
        )
      )
        return send(res, 400, { error: error.message });
      // Sourcify's silence has its own name above: what is left is the index, or us.
      reportFailure(error);
      return send(res, 502, { error: "Data source unavailable" });
    }
  };
}
