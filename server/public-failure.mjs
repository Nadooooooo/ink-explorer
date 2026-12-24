// What a failed read becomes for whoever asked the API: a stable name instead of an internal message.
// Three names exist for a source that does not answer: "nodeUnavailable" (our node), "indexUnavailable"
// (the index, with its reason) and "Data source unavailable" (any other service). They are message keys
// of the site, and docs/API.md lists them.
import { IndexUnavailableError } from "./index-source.mjs";
import { UpstreamHttpError } from "./block-indexing.mjs";
import { ChainReadError, ChainUnavailableError } from "./chain-reader.mjs";
import { SourcifyUnavailableError } from "./sourcify.mjs";

/** Our node did not answer, or is not following the chain. */
export class NodeUnavailableError extends Error {
  constructor(cause) { super("nodeUnavailable", { cause }); this.name = "NodeUnavailableError"; }
}
/** Another service did not answer a read our node takes part in: its silence is not the node's. */
export class ServiceUnavailableError extends Error {
  constructor(cause) { super(GENERIC, { cause }); this.name = "ServiceUnavailableError"; }
}
/** A node that restarts is back in seconds. The page asks again by itself after five. */
export const NODE_RETRY_SECONDS = 3;

const GENERIC = "Data source unavailable";
// The own words of a refusal that names what is missing are kept: the receipts of an old block come
// from history providers, and our node being well or not changes nothing there.
const BROKEN_ANSWER = /^(?:Malformed (?:RPC answer|head|logs)|Incomplete block range)$/;
const noAnswer = error => error?.name === "AbortError" || error?.name === "TimeoutError"
  || error instanceof TypeError && error.message === "fetch failed";
const nodeFailed = error => !(error instanceof ServiceUnavailableError) && (error instanceof ChainReadError
  || error instanceof ChainUnavailableError && error.message === GENERIC
  || error instanceof Error && (error.message === GENERIC || BROKEN_ANSWER.test(error.message))
  || noAnswer(error));

/** Runs a read whose source is our node, and says so when it fails. Any other error passes unchanged. */
export async function fromOwnNode(read) {
  try { return await read(); }
  catch (error) { throw nodeFailed(error) ? new NodeUnavailableError(error) : error; }
}

/** Runs a read of another service inside an answer of our node, so that a failure is not blamed on the node. */
export async function fromOtherService(read) {
  try { return await read(); }
  catch (error) { throw noAnswer(error) || error instanceof Error && error.message === GENERIC ? new ServiceUnavailableError(error) : error; }
}

/** `{ status, body, headers }` for an error no route answered itself. */
export function publicFailure(error) {
  // The index answered: this record does not exist. That is not an outage.
  if (error instanceof UpstreamHttpError && error.status === 404) return { status: 404, body: { error: "Not found" }, headers: {} };
  // The index refused the request itself: trying again would not help.
  if (error instanceof UpstreamHttpError && error.status === 422) return { status: 400, body: { error: "Invalid parameters or cursor." }, headers: {} };
  // The index is closed and only it knows this answer. No Retry-After: nobody knows when it opens.
  if (error instanceof IndexUnavailableError) return { status: 503, body: { error: "indexUnavailable", reason: error.reason }, headers: {} };
  if (error instanceof NodeUnavailableError) return { status: 503, body: { error: "nodeUnavailable" }, headers: { "retry-after": String(NODE_RETRY_SECONDS) } };
  if (error instanceof ChainUnavailableError) return { status: 503, body: { error: error.message }, headers: {} };
  // The status an outside service answered is useful to a caller, and Sourcify has a name of its own;
  // any other message is for our log.
  const own = error instanceof UpstreamHttpError || error instanceof SourcifyUnavailableError;
  return { status: 502, body: { error: own ? error.message : GENERIC }, headers: {} };
}
