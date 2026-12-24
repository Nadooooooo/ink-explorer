# HTTP and WebSocket interface

The browser calls the same origin that served the page. Mainnet paths start with `/api`; Sepolia paths start with `/testnet/api`. The main worker forwards Sepolia requests to a separate loopback worker. JSON routes send `Cache-Control: no-store` to browsers even when the server uses its own short-lived cache.

This is the interface used by Ink Explorer. It is not a general replacement for Blockscout's API. The local node answers what the chain itself can state, and the public index the rest. Local node health always describes the node configured for this instance.

## Health and overview

| Route | Returns |
| --- | --- |
| `GET /api/health` | Process uptime, live stream clients, sequence and sample time. `ok: true` means the HTTP process is answering; check `/api/network` for node health. |
| `GET /api/live/status` | Current stream state, head, client count and sample time. |
| `GET /api/overview` | Chain stats, eight recent blocks, ten transactions, transaction chart, local network snapshot and source labels. |
| `GET /api/network` | Execution and rollup sync, heads, peers, gas, L1 relay and available disk measurements. |
| `GET /api/sources` | Whether each source answers: `index` (`mode`, `state`, `reason`, `since`, `credits`) and `node` (`online`, `synced`, `head`). |
| `GET /api/search?q=...` | Matches for a hash, an address, a block number or a name. The local node and the names known to this explorer answer while the index is closed; the answer then carries `_ink_scope: "known"`. An empty query returns `items: []`. |

For example:

```bash
curl http://127.0.0.1:4188/api/overview
curl http://127.0.0.1:4188/testnet/api/network
```

While the local node is unavailable, routes read from it answer [`nodeUnavailable`](#when-our-node-does-not-answer), and routes read from the index are not affected. Network fields can be null or mark themselves unavailable. Do not infer node health from `GET /api/health` alone.

## Sources and a closed index

`GET /api/sources` reads local memory only and costs the index nothing:

```json
{
  "index": { "mode": "instance", "state": "closed", "reason": "challenge", "since": "2026-12-22T10:05:00.000Z", "credits": null },
  "node": { "online": true, "synced": true, "head": 64516860 }
}
```

- `mode` is `keyed` when a Blockscout API key is installed, else `instance`.
- `state` is `open`, `closed`, `off` (disabled by the operator) or `unknown` (not asked yet).
- `credits` is `{ "remaining", "observedAt" }` with a key, once the index has reported it.

When the index cannot be asked and only it knows the answer, a route returns HTTP 503 without `Retry-After`:

```json
{ "error": "indexUnavailable", "reason": "challenge" }
```

| `reason` | Meaning | When to ask again |
| --- | --- | --- |
| `challenge` | The index answers programs with a browser challenge | When `/api/sources` no longer says `closed` |
| `key` | A key is missing or refused | After the operator installs one |
| `plan` | The plan of the key does not cover the call | After the operator changes it |
| `credits` | The allowance of the day is used, or kept for other calls | After 00:00 UTC |
| `busy` | Too many calls are waiting | In a few seconds |
| `off` | The operator disabled the index | Not until it is enabled |

Objects read from the local node carry `_ink_source: "node"`. They keep the JSON shape of the index, with `null` for what the node cannot know. Read `null` as unknown, never as zero. These answers are sent with `X-Ink-Data-Status: fresh`.

A list read from the event logs the node still keeps says how far back it goes in `_ink_window`: `from_block`, `to_block`, `blocks` and `from_timestamp` (address lists add `to_timestamp`). The span is the same on every list, 9,900 blocks, so token transfers, the transfers of one token and the transfers and events of one address all stop at the same block. Older history needs the index.

Times of blocks, transactions, token transfers, logs and `_ink_window` are written as the index writes them, with six decimals (`2026-12-23T22:05:54.000000Z`). The live stream, `/api/overview`, `/api/sources`, `observedAt` and `sampledAt` keep three decimals.

An error never carries the internal message of a failed read. `POST /api/contract-rpc` answers `502 Contract query failed`, the approvals routes `502 Data source unavailable` (or `approvalHistoryIncomplete` when one block holds more approvals than a read can return), and the verification routes `503 verificationServiceUnavailable` for Sourcify and `502 Data source unavailable` for Blockscout; each is a message key of the site.

## When our node does not answer

A route that reads the local node answers HTTP 503 with `Retry-After` when the node refuses the connection, takes too long, is not synced or sends an incomplete answer:

```json
{ "error": "nodeUnavailable" }
```

Ask again after the number of seconds in `Retry-After`. A restarting node is usually back within a minute. This is not the closed index: only the node decides when these routes answer again.

| Answer | Source that failed | `Retry-After` |
| --- | --- | --- |
| `503 nodeUnavailable` | The local node | Yes |
| `503 indexUnavailable`, with `reason` | The index, closed to this explorer | No, see the table above |
| `503 oldResultsUnavailable` | The history providers, asked for receipts that the local node no longer holds | No |
| `502 Data source unavailable` | Any other service, or an unexpected error; the cause stays in the server log | No |

## Data freshness and fee semantics

Indexed responses expose `X-Ink-Data-Status: fresh|stale` and
`X-Ink-Data-Fetched-At` (UTC ISO timestamp) without changing their JSON shape.
`stale` means an upstream outage required a saved response; its original fetch
time is preserved through memory caches and both API proxies. Composed responses
report the oldest contributing snapshot and are stale if any source fell back.
`fresh` describes the fetch, not the upstream index's own synchronization state.
Local-node-only endpoints do not inherit index freshness headers.

The interface warns about fallback snapshots with their date and a retry action.
Node status is separate and must not imply that every index is available. Cache
entries with invalid or future timestamps are rejected. A saved response is used for
24 hours at most, or seven days while the index is closed; advanced filters do not use stale fallback responses.

Indexed block `transaction_fees` represent L2 execution fees, excluding L1 data
fees. The block UI labels this explicitly; transaction pages carry the individual
L1 amounts. Live node block frames have `_live: true` and `transaction_fees: null`
until indexed receipts provide the actual fee. Base fee multiplied by gas used
is not a replacement for actual charged fees. Index refreshes enrich matching
live rows and replace superseded hashes at the same height.

ETH and token integer formatting never converts nonzero base units into an
apparent zero. Compact rows show a localized lower bound for amounts below their
display precision; exact values remain available in detail views, title text
and raw exports. Missing token decimals stay explicitly in base units and do not
produce fabricated fiat balances.

## Indexed reads

`GET /api/explorer/*` accepts only these Blockscout v2 shapes, answered by the local node or by the index:

- collection routes: `stats`, `addresses`, `blocks`, `transactions`, `tokens`, `smart-contracts`, `token-transfers`, `internal-transactions`, `advanced-filters`;
- a block by height or hash, and its transactions;
- a transaction by hash, plus its token transfers, internal transactions, logs, state changes or raw trace;
- an address by hash, plus balances, counters, transactions, tokens, NFTs, token transfers, internal transactions, logs or coin-balance history (paged and daily);
- a smart contract by address, and verification configuration;
- a token by address, plus transfers, holders and NFT instances or an instance’s transfers and separate total transfer count;
- Optimism deposits, withdrawals, batches, games and their counts; blocks and transactions by batch; ERC-4337 operation lists and individual details.

`GET /api/stats/*` forwards read-only Stats Service paths using a restricted path character set. `GET /api/contract-info/pools` and `/api/contract-info/pools/:address[/check]` supply pool metadata. All upstream query strings are limited to 4096 characters. Invalid explorer or pool paths return HTTP 400. A record that the index does not hold returns HTTP 404 with `{"error":"Not found"}`. A request that the index refuses, such as an unknown parameter, returns HTTP 400 with `{"error":"Invalid parameters or cursor."}`. A failed upstream request normally returns HTTP 502, a closed index [HTTP 503](#sources-and-a-closed-index), and a node that does not answer [HTTP 503 with `Retry-After`](#when-our-node-does-not-answer); a verified disk snapshot may be served instead for up to 24 hours (seven days while the index is closed) during connection failures, rate limits or upstream server errors. Serving a fallback preserves its original fetch time; repeated outages cannot extend that lifetime. Permanent 4xx responses fail instead of resurrecting cached records.

Indexed responses keep the upstream JSON shape. Check the upstream API documentation before depending on a field, and handle missing fields: indexing can lag the current block.

Four additions complete the index with facts read from the local node; a slow or failed read returns the index answer unchanged:

- token symbols keep the contract's own capitals (`kBTC`, `NVDAx`) where the index writes them all in capitals;
- `exchange_rate` of ETH balances and wrapped ETH is the price of the page header, on Ink Mainnet;
- pool `fee` comes from the pool contracts, or the last swaps when a hook decides it, for Uniswap v4 and Slipstream, and for Curve and Velodrome v2 when the index has none; `fee_dynamic: true` marks a fee that the pool changes over time;
- `transactions/:hash/state-changes` rows hold proven `balance_before` and `balance_after`. The index answers `null`, or counts from zero, the first time a transaction's balances are requested. A row that cannot be proven yet has `null` balances and the answer carries `is_pending_update: true`. The same flag marks blocks younger than 20, whose internal calls are not indexed yet: ask again a few seconds later.

`transactions/:hash/internal-transactions` with no item and `meta.status: 2` also means "not indexed yet", not "none".

Browser reads have a 20-second deadline covering both connection and JSON body. Address profiles reject a missing or different hash, show an error and allow retry without leaving the address. Navigation cancels obsolete profile requests. Failed holdings/counter requests remain visibly unavailable rather than being shown as zero. Advanced-filter reads allow 75 seconds to preserve the upstream query budget.

Network snapshots also include `derivation`: `online`, `synced`, `l1Block`, `l1Head`, `lag` and `ageSeconds`. `synced` at the top level describes the execution head; `derivation.synced` describes independent L1 processing. A live execution head does not prove that safe/finalized validation is progressing. Overall network health remains degraded if derivation is unavailable, more than 150 L1 blocks behind, or more than 30 minutes behind the reported L1 head. A stale, future-dated or incoherent L1 head also fails readiness.

Advanced filters preserve the Blockscout query and cursor parameters. Amount bounds are decimal ETH or token units, not wei. Queries can take up to 65 seconds; the Sepolia proxy allows 70 seconds. A filtered query never falls back to an expired disk snapshot after an upstream failure. Successful pages have a short (15-second) cache. CSV output remains a browser operation and uses raw amounts.

`GET /api/v1/transactions` lists one row per parent transaction. A search by status or end date, alone or within one type or one method, does not scan the index: it walks the blocks back from that moment, from the local node while it still holds the receipts and from the index block by block before that. `meta.source` says which (`node` or `indexed`). For a type or a method, the node's own blocks tell which ones match and the index is asked for those only. A type means the same as in the index: `COIN_TRANSFER` moves ETH, `CONTRACT_INTERACTION` reaches an address with code, `CONTRACT_CREATION` has no recipient. Other filters, such as one account, read the index, at most eight pages when nothing matches. A search that finds nothing goes on for up to ten seconds before it answers. A short or empty page with a cursor means that older blocks are still to read; an empty one also gives `searched_to_block`, the oldest block it looked at, so the reader knows how far the search went. A search stops after 45 seconds with HTTP 504.

## Usage totals

`GET /api/usage?range=24h` (or `7d`, `30d`, `90d`) returns the requests counted by the Node site server: totals by kind, hourly or daily points, the most used RPC methods, API endpoints and pages, and the response times as upper bounds. Both networks share one counter. Only requests arriving through the proxy are counted; health checks and calls to this endpoint are not. `requests` is everything; `pages` are the pages browsers open, `robots` the pages read by programs (named in `top.robots`), and `mixed` the pages counted before `robotsSince`, when the two were not told apart. `server/usage-stats.mjs` keeps totals only: never an address, a wallet or a URL. Other hosting modes do not serve this route, and the page then shows its source as unavailable.

## Wallet-safe contract RPC

`POST /api/contract-rpc` accepts JSON with `method` and `params`. Allowed methods are `eth_chainId`, `eth_blockNumber`, `eth_getTransactionReceipt`, `eth_getCode`, `eth_call` and `eth_estimateGas`. Calls and estimates require a valid contract address, bounded calldata and transaction fields from a fixed allowlist. Calls use the `latest` block. The server checks the RPC chain ID, rejects cross-origin browser requests and limits queries per client address.

```bash
curl -X POST http://127.0.0.1:4188/api/contract-rpc \
  -H 'content-type: application/json' \
  -d '{"method":"eth_getCode","params":["0x4200000000000000000000000000000000000006","latest"]}'
```

A successful response contains the JSON-RPC result plus `source` (`local` or `public`) and `chainId`. The public fallback is used only for reads and simulation when the local node is not ready. Signing and transaction broadcast methods are never accepted here. Contract writes in the UI are handed to the visitor's wallet after simulation and explicit confirmation.

## Media

`GET /api/media?url=...` caches supported token and NFT media. Fetches use public HTTPS destinations and validate each redirect, pinning the checked DNS address for the connection. The handler also accepts `ipfs://` input and resolves it through its public IPFS gateways. Downloads are limited to 16 MiB for images and 64 MiB for MP4 or WebM video. Generated thumbnails are limited to 2 MiB. Install FFmpeg with `libwebp` support on servers that generate previews.

Use `kind=original` for original bytes, `kind=info` for media metadata, and `kind=thumbnail` for a preview. Byte responses expose `X-Media-Cache` with `HIT` or `MISS`. Treat remote artwork and metadata as untrusted.

## Live stream

Connect to `WS /api/live` or `WS /testnet/api/live`. Frames use protocol `ink-observer.live.v1`. A client first receives a `welcome` frame after the first local sample. Subsequent `network` frames report status; `block` frames indicate a new local head. Each frame has a monotonic process-local `sequence`, `sentAt`, `network`, `block` and `transactions`. The server sends WebSocket heartbeats and accepts the text `ping`, replying with a small `pong` JSON frame. Reconnect after a close and use the snapshot to restore state; sequence numbers do not survive a process restart.

One visitor may hold 20 live connections and the process 3000 in all (`INK_LIVE_PER_VISITOR`, `INK_LIVE_TOTAL`). Past either number the upgrade answers `503` with `Retry-After: 30`; the browser then reads `/api/live/snapshot` and reconnects later.

The `ink-observer.live.v1` protocol identifier is retained for existing clients after the Ink Explorer rename. Do not infer the public project name from that identifier.

The stream is sampled from the configured local nodes. If they are missing or syncing, it will not invent blocks from the public explorer index.

## Address balance provenance

For `GET /api/explorer/addresses/{address}`, address metadata remains from the Ink index. When possible, the ETH `coin_balance` is checked against the local node at `block_number_balance_updated_at`. The node must report the expected chain, complete sync and a fresh execution head. The balance read uses EIP-1898 `{blockHash, requireCanonical: true}`, binding it to one canonical block rather than a moving height. The complete verification has a five-second deadline.

`balance_check` reports `matched` or `corrected`, `source: "local"`, the original `indexed_balance`, `block_number`, `block_hash` and `checked_at`. A disagreement replaces the displayed amount with the exact node balance and is shown explicitly in the interface. If the node is unavailable, stale, on another chain, lacks the historical block, or rejects the canonical read, the index amount remains available with `balance_check.status: "unavailable"`; the interface labels it unverified. This does not imply that token balances, counters or contract metadata have been verified by the node.

An OP Node `current_l1` cursor can be one block ahead of its perceived `head_l1`. That is considered coherent only when both block hashes are valid and distinct, the cursor's `parentHash` matches the observed head hash, and the cursor timestamp is newer. Raw heights remain unchanged in the response. Missing ancestry, forks at an equal height, larger ahead gaps, stale observations and future timestamps cannot claim readiness. The 150-block and 30-minute behind limits are unchanged. See the upstream [SyncStatus definition](https://pkg.go.dev/github.com/ethereum-optimism/optimism@v1.19.6/op-service/eth#SyncStatus).

`GET /api/address-balance/{address}` reads the current ETH balance from the local node alone, at the hash of its latest block: `schema`, `chainId`, `address`, `balance` (wei, as a decimal string), `block` (`number`, `hash`, `timestamp`), `observedAt` and `source: "local"`. It answers `400` for an invalid address or any query string, and `503 nodeUnavailable` instead of a balance when the node is not synced or its latest block is more than 15 seconds old.

## Wallet settings

`GET /api/wallet/config` returns `chainId` and the public WalletConnect `projectId` of this deployment, or an empty string when none is configured. It holds no secret.

## Routes of the site server

`GET /api` (a JSON description of this interface) and `POST /api/rpc` (the public JSON-RPC shown on the `/developers` page) are answered by the site server, `server/public-site.mjs`, and exist only behind it. The API server started alone by `npm start` answers its not-found page there. The same holds under `/testnet`.

## Names, Dapps and publication forms

`GET /api/names/protocols`, `/domains:lookup`, `/addresses:lookup`, `/domains/:name` and
`/domains/:name/events` use the fixed BENS service. Protocol discovery retains ENS
and protocols deployed for the selected Ink network. Lookup queries use `protocols`; individual domains and their events use
`protocol_id`. Mainnet Ink names use `zns-ink`. Registration can occur on another
chain, so its transactions are not linked as Ink transactions. Encoded path
separators and traversal names are rejected.

`GET /api/dapps` returns the selected chain’s marketplace catalogue. External
application websites must be HTTPS; official explorer destinations are filtered
from visitor-facing actions.

### Contract verification

A verification goes to one of two public services:

- **Blockscout**, the public instance, while the index is open and no API key is installed;
- **Sourcify** (sourcify.dev), a public repository that this explorer reads, when the index is closed or read with a key.

`GET /api/explorer/smart-contracts/verification/config` says which one applies now: `_ink_destination` is `"sourcify"` in the second case, and absent in the first.

`POST /api/verification/submit` takes JSON (3 MiB at most) and sends the sources to that service, which publishes them. It does not sign or broadcast anything.

| Field | Meaning |
| --- | --- |
| `address`, `consent: true` | Required. The consent covers the named destination only. |
| `destination` | `"sourcify"` sends to Sourcify, whatever the state of the index. Left out, the request is for Blockscout. |
| `method` | For Sourcify: `standard-input` (default), `vyper-standard-input`, `solidity-metadata`. For Blockscout: `standard-input` (default), `vyper-standard-input`, `flattened-code`, `vyper-code`, `multi-part`, `vyper-multi-part`, `sourcify`. |
| `source` | A string of 2 MiB at most: the standard JSON input with the content of every source, or the source text for the two single-file methods. For `solidity-metadata`, a JSON object `{"metadata": …, "files": {"name": "content"}}`. Not needed for the Blockscout method `sourcify`. |
| `compiler_version` | Such as `v0.8.24+commit.e11b9ed9`. Not used by `solidity-metadata`, which names its compiler, nor by `sourcify`. |
| `contract_name` | Required by Sourcify for standard input: `path/File.sol:Name`, or `Name` when a single file declares it. |
| `creation_transaction` | Sourcify only, optional: the hash of the creation transaction. It lets Sourcify check the creation code too. |
| `license_type` | Required by Blockscout, except with `sourcify`. Not sent to Sourcify. |

With `solidity-metadata`, files are matched to the metadata by their content (keccak-256), so their names do not matter. A source already written in the metadata need not be sent.

The answer is a ticket:

```json
{ "ticket": "…", "address": "0x…", "status": "pending", "message": "", "destination": "sourcify" }
```

| HTTP status | Meaning |
| --- | --- |
| `202` | Accepted. `status` is `pending`; or already `verified` with `message: "verificationAlready"` when Sourcify holds this contract, or `failed` with the reason in `detail` when it refuses the input. |
| `200` | `status: "failed"`, `ticket: null`, `message: "verificationSourcesMissing"`: `detail` lists the files that the metadata names and the request lacks. Nothing was sent. |
| `400` | The request is not valid. `error` says why. |
| `409` | `verificationDestinationChanged`: the request was for Blockscout, which cannot take it now. Nothing was redirected: read the configuration again and ask for a new consent. |
| `429` | More than five requests in a minute from one visitor, or too many running verifications. |
| `502` | `Data source unavailable`: Blockscout did not answer. |
| `503` | `verificationServiceUnavailable`: Sourcify did not answer. |

`GET /api/verification/status/:ticket` returns the same object, with `status` `pending`, `verified` or `failed`. A ticket expires after 15 minutes, then answers 404. Sourcify is asked when this route is read, at most every two seconds; Blockscout announces its result on a live subscription kept for two minutes. The browser stops asking after one minute and offers a further check. A pending request is never reported as verified.

### Public tags

`GET /api/public-tags/types` lists supported types. `POST
/api/public-tags/submit` accepts the company/contact fields, address, label,
comment and explicit consent; up to 20 labels can be proposed together. Optional
label links/icons must be HTTPS, colors must be six-digit hex, and public
descriptions are bounded. HTTP 202 is an acknowledgement of a pending proposal.
There is no public queue endpoint. Contacts are stored in mode-0600 files under
`data/community-tags/<chain-id>/requests`, outside Git and the served frontend.
Only operator approval adds public profile metadata. Rejection never adds a tag.
Concurrent moderation is serialized, retaining all approved labels. Operator
instructions are in the README. These labels are this instance’s decisions,
not statements of verification or endorsements by the public index.

Publication forms accept only same-origin browsers or `EXPLORER_BROWSER_ORIGIN`.
They have bounded bodies, upstream deadlines and per-client rate limits. All
actual publication tests use temporary stores and mock upstream services.

Per-client limits (contract reads, approvals, tags, source verification and live
connections) count the visitor, not the proxy. Behind the hosted site every
request reaches the API from loopback, so the site passes on the address
Cloudflare gives it in `x-ink-client-address`; the gateway forwards that header
only for a caller holding the origin token, and the API accepts it only from a
loopback peer. An IPv6 visitor counts by its /64. Addresses stay in the memory of
the limit counters and are never written.

The native `/api/explorer/stats?gas_oracle=updated` response requests the updated gas oracle and
contains, for each priority, the price in wei and the priority fee. `time` is `null`: the node cannot state how long an inclusion takes. Its cache is
isolated from the legacy numeric gas estimates used in `/api/overview`.

Without `gas_oracle=updated`, the stats endpoint preserves the legacy numeric
gas-price shape for existing clients. The detailed and legacy responses use
separate caches, including when both are requested during a rolling update.

## Public deployment and approvals

Static Vercel deployments forward `/api/*` and `/testnet/api/*` through a fixed operator-configured public HTTPS origin. `/api/live/config` provides the public WebSocket URL; `/api/live/snapshot` returns the same network/block/transaction frame over HTTP when WebSockets are unavailable. Both networks remain scoped by the path.

- `GET /api/approvals/:owner/events?from=0&to=...&snapshot=...`: standard owner-indexed approval events, collapsed by permission within the scanned range. `next` is a contiguous continuation when a saturated range had to be split. Follow all continuations and collapse newer events across ranges before checking state. An unsplittable saturated block fails instead of claiming complete discovery. The history index accepts only a few requests per hour from one server: identical scans share one answer for 60 seconds, and a long limit returns `503` with `{ "error": "approvalIndexBusy", "retryAfter": <seconds> }` and the matching `Retry-After` header. While that limit lasts, the server may answer from the owner’s own transactions instead: `complete: false, partial: true, retryAfter: <seconds>`. Such an answer misses permits and approvals made by other contracts, so never present it as the full list.
- `POST /api/approvals/:owner/state` with `{ "items": [...] }`: up to 12 validated ERC-20, individual ERC-721 or operator permission records. Returns exact decimal amounts, boolean/unknown status, canonical block/hash, source and chain ID. Operator standard is checked through ERC-165; metadata failure does not invent decimals. Reads are bounded, rate limited and never cached as current permissions.

There is no server-side revoke/broadcast endpoint. Simulation uses the existing restricted contract RPC; signing and transmission happen only in the owner’s wallet. Permit2 and non-standard/unindexed events are outside the discovery scope.
