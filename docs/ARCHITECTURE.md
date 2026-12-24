# Architecture

Ink Explorer serves a React interface with a Node HTTP and WebSocket API. The same release can run as a single Node application or use a separate document renderer and API gateway. Mainnet and Sepolia use separate chain workers.

## Find your way through the source

| Area | Source |
| --- | --- |
| Browser entry and route dispatch | [main.tsx](../src/main.tsx), [App.tsx](../src/App.tsx), [page-seo.ts](../src/page-seo.ts) |
| Menus, anchors and internal navigation | [Navigation.tsx](../src/Navigation.tsx), [ExplorerLink.tsx](../src/ExplorerLink.tsx), [network.ts](../src/network.ts) |
| Ledger pages and less common routes | [LedgerPages.tsx](../src/LedgerPages.tsx), [ExplorerPages.tsx](../src/ExplorerPages.tsx) |
| Application catalogue and charts | [InkEcosystem.tsx](../src/InkEcosystem.tsx), [Apps.tsx](../src/Apps.tsx), [Statistics.tsx](../src/Statistics.tsx) |
| Filters, precise amounts and CSV | [FilteredActivity.tsx](../src/FilteredActivity.tsx), [activity-data.ts](../src/activity-data.ts) |
| Deferred page files, first paint and link intent | [page-files.ts](../src/page-files.ts), [PageBoundary.tsx](../src/PageBoundary.tsx) |
| Waiting mark versus missing value | [Reading.tsx](../src/Reading.tsx) |
| HTTP requests, cancellation and cache notices | [api-request.ts](../src/api-request.ts), [server.mjs](../server/server.mjs) |
| Node readiness and canonically observed blocks | [node-readiness.mjs](../server/node-readiness.mjs), [canonical-feed.mjs](../server/canonical-feed.mjs) |
| Wallet operations and approved RPC methods | [ContractInteraction.tsx](../src/ContractInteraction.tsx), [contract-abi.ts](../src/contract-abi.ts), [contract-rpc.mjs](../server/contract-rpc.mjs) |
| Recovery after a refused or slow read | [recovery.ts](../src/recovery.ts), [index-progress.ts](../src/index-progress.ts), [ErrorState.tsx](../src/ErrorState.tsx) |
| Exact facts from our node that complete the index | [chain-facts.mjs](../server/chain-facts.mjs), [state-balances.mjs](../server/state-balances.mjs), [transaction-walk.mjs](../server/transaction-walk.mjs) |
| Token approvals history | [Approvals.tsx](../src/Approvals.tsx), [approvals.mjs](../server/approvals.mjs) |
| Public usage counter | [Usage.tsx](../src/Usage.tsx), [usage-data.ts](../src/usage-data.ts), [usage-stats.mjs](../server/usage-stats.mjs), [robots.mjs](../server/robots.mjs) |

Start a small change in the module that owns the behavior. Put a substantial new page family in a focused module and wire it into route dispatch. For tests, find the nearest suite by its command in [package.json](../package.json).

## Data and network flow

The browser derives its chain from the path. Mainnet uses unprefixed URLs and Sepolia uses `/testnet/`. Internal links, HTTP requests and WebSockets carry the same network prefix. A network change reloads the page so in-memory state from the previous chain cannot carry across. In a local installation the main server forwards the Sepolia prefix to a loopback worker. [Browser network selection](../src/network.ts) · [Sepolia proxy](../server/testnet-proxy.mjs)

1. The browser fetches indexed data from `/api/` on the page's origin. For separated hosting, the frontend can use the public build option `VITE_PUBLIC_API_ORIGIN`.
2. The chain worker answers from its own node what the chain can state, and asks the index for the rest. It validates responses and returns data plus freshness headers. Eligible outages can reuse a verified disk response for up to 24 hours, or seven days while the index is closed, always with its original timestamp. Advanced filtered queries preserve their own bounded retry and cache rules.
3. The browser discovers the live WebSocket from `/api/live/config`. It uses HTTP snapshots when the socket is unavailable. Pending indexing and degraded local node observations remain explicit. [Endpoint and transport contracts](API.md)

| Source | Responsibility |
| --- | --- |
| OP-Reth and OP Node | Our own node. Every block and transaction body at any height; current balances, code, storage and calls; receipts, logs and past state for about the last 10,000 blocks; safe and finalized progress |
| History providers | Public Ink RPC endpoints, asked only for receipts, logs and state that our node has pruned |
| Blockscout v2, "the index" | What no node keeps: full address history, holders, internal calls, bridge lists, batches, dispute games, user operation lists, search among every name |
| Blockscout Stats Service | Counters and time series |
| Blockscout Contract Info | DEX pools and market figures |
| Ink public RPC | Supported read and simulation fallback, identified as public in responses |

### Node first, index second

A *family* answers a group of `/api/explorer/` paths from the node, in the JSON shape of the index. A `node-first` family is asked before the index, and may leave a request to it. An `index-first` family answers when the index is closed, fails or must be spared. Objects read from the node carry `_ink_source: "node"`, and a value the node cannot know is `null`: it is never estimated. A path without a node answer needs the index. [Families](../server/node/families.mjs) · [Chain reader](../server/chain-reader.mjs)

The families share what they would otherwise each write: the decoding of token transfers and standard events and the span of blocks the node keeps ([event-logs.mjs](../server/node/event-logs.mjs)), proxy detection ([proxies.mjs](../server/node/proxies.mjs)), the checks of a list's query and its page size ([query.mjs](../server/node/query.mjs)), and the address object with its names ([parties.mjs](../server/node/parties.mjs)). Outside the families: the checks of a value read from the chain and the one time format ([chain-values.mjs](../server/chain-values.mjs)), a map that keeps only its newest entries ([bounded-map.mjs](../server/bounded-map.mjs)), a JSON body refused while it is read once it passes its limit ([bounded-json.mjs](../server/bounded-json.mjs)), reads shared between identical requests ([answer-cache.mjs](../server/answer-cache.mjs)), and the public name of a failed read ([public-failure.mjs](../server/public-failure.mjs)).

| Page or section | Read from |
| --- | --- |
| Home, blocks, block | Node |
| Transactions, transaction, recent token transfers | Index first. When it is closed: the node, and a history provider for receipts and logs older than about 10,000 blocks |
| Address: balance, code, contract state | Node |
| Address: known tokens held, token transfers, events | Index first. When it is closed: the node, for known tokens and about the last 10,000 blocks |
| Address: transactions, internal calls, balance history | Index |
| Token list, token and NFT pages | An open index or the node, whichever knows more for that path. When the index is closed: the node, for known tokens and recent transfers |
| Token: holders and their count | Index |
| Verified contracts | Sourcify and the node; the index for a search by name or language |
| Search | Index first. When it is closed: blocks, transactions, addresses, known tokens and names |
| User operations of one transaction | Index first. When it is closed: the node |
| Deposits, withdrawals, batches, dispute games, user operation lists | Index |
| Charts and network totals | Blockscout Stats Service |
| Pools | Blockscout Contract Info; fees from the node |

The code of each family is the reference for its exact limits.

### The index, its key and its credits

Blockscout serves programs through `https://api.blockscout.com/{chainId}/api/v2` with a key. An instance host may answer a program with a browser challenge. The explorer never tries to pass that challenge: the index is then *closed*. One module knows the address, the key, the state and the cost of a call. [Index source](../server/index-source.mjs)

- The free plan gives 100,000 credits a day, and most calls cost 20 to 50. Calls the node could also answer stop when `BLOCKSCOUT_RESERVE` credits remain (60,000 by default). The rest is kept for what only the index knows. The allowance returns at 00:00 UTC.
- The key is read from a file that is checked every 15 seconds, so installing or replacing it needs no restart. `ops/set-blockscout-key.sh` tests and installs it. [Operator steps](FORKING.md#install-a-blockscout-key)
- `GET /api/sources` publishes the state, never the key.

### When the index is closed

An API route that only the index can answer returns `503 {"error":"indexUnavailable","reason":...}`. The page states it once: the first section that needs the index explains it, and the next ones use one line. A page can ask for that line with `<ErrorState compact …/>`. The footer and the network page tell which source answers. [Error block](../src/ErrorState.tsx) · [Sources](../src/DataSources.tsx)

A closed index is not a passing failure. The browser reads `/api/sources` after one minute, then every two, four and five minutes, and asks for the section again only when the index is no longer reported closed. "Retry" asks at once. [Recovery](../src/recovery.ts)

Record documents follow the same distinction. A record that was read, or whose only source is closed, is a complete page (200). A failed or late read is temporary (503 with `Retry-After`). A record that does not exist is a 404. A lasting closure is not a 503, because search engines drop pages that answer it for days. [Record documents](../server/record-arrival.mjs)

### Monitoring

`scripts/production-monitor.mjs` checks both networks every five minutes and writes `data/production-monitor/status.json`. Routes backed by the node must answer whatever the index does. A closed index is reported under `index`, with its reason and its beginning, and does not make a round unhealthy. The Stats Service recomputes its totals every two hours, so a block total counts as late after three hours. `scripts/post-deploy-test.mjs` applies the same rules after a deployment. [Rules](../scripts/monitor-checks.mjs)

Each worker has independent memory and live state. Upstream disk cache keys hash the complete upstream URL, including the network-specific origin or chain ID. Media blobs are keyed by the exact media URL. The cache budget is enforced by background pruning. Cached data and generated media are disposable. [Worker implementation](../server/server.mjs) · [Media cache](../server/media-cache.mjs)

## Application catalogue

`/apps` lists the applications in the [official Ink directory](https://inkonchain.com/apps) and `/testnet/apps` shows the entries available on Ink Sepolia. [Catalogue data](../src/ink-ecosystem.json) contains original summaries and the published categories, tags and links from the [official source snapshot](https://github.com/inkfoundation/ink-web-app/blob/fe4972f1c71176df76b44a480e46724df64790a5/src/app/%5Blocale%5D/apps/_components/apps-data.json). [Translated summaries](../src/ecosystem-summaries) hold one file per language, keyed by application ID; the browser only loads its own. Logos load from their published URLs with an initial as fallback. The catalogue is available even when Blockscout is offline. Existing marketplace detail URLs and `/api/dapps` continue to use Blockscout.

After reviewing and updating the catalogue, run `node scripts/generate-ecosystem-index.mjs` to refresh the compact route index and `npm run build` to update the directory and application pages. Each network’s sitemap uses that index to list the canonical detail URL in every supported language for each application available on the network. The build captures each detail from the open React directory and stores its navigation once per language and network. Node, Vercel and Cloudflare compose each document from that navigation and the requested application. The name, summary, website and catalogue link work before JavaScript loads. [Browser journeys](../scripts/apps-direct-browser-test.mjs) · [Document tests](../scripts/page-prerender-test.mjs)

## Documents and SEO

The build captures localized page shells and record templates in `dist/snapshots/`. These templates have no captured chain observations. The browser renders indexed and live state after startup. Document adapters can fill record shells using bounded observations for the requested network. [Snapshot selection](../server/page-snapshots.mjs) · [Record arrival](../server/record-arrival.mjs)

The route parser and metadata definitions are shared between the browser and document renderers. The server returns the title, canonical, language alternatives, social metadata and structured data before JavaScript runs. It handles unknown routes with HTTP 404 and emits network-specific sitemaps. Update the shared definition and verify both a direct request and browser navigation when changing a route. [Route parser](../src/page-seo.ts) · [Metadata](../src/page-metadata.ts) · [Document renderer](../server/page-document.mjs)

The local Node server serves pages and the API in one process per chain. A split installation can render public pages through the Node site server, a Vercel function or the Cloudflare Worker. The hosting adapter forwards public API and WebSocket traffic to the chain servers. [Node site](../server/public-site.mjs) · [Vercel page function](../api/page.mjs) · [Cloudflare Worker](../cloudflare/worker.mjs)

Pages that ship as separate files are loaded before the first React render, for two seconds at most, while the document keeps its own placeholder. Pointing at, touching or focusing an internal link starts loading the file of its page, and a followed link waits up to 600 ms for it. When a file cannot be read, a tab left open across a release usually, the link becomes a full navigation; a page that still fails shows an error with a retry and keeps the header and menus. [Deferred files](../src/page-files.ts) · [Browser test](../scripts/page-files-browser-test.mjs)

The site server compresses text with Brotli or gzip once per file and keeps the result. [Compression](../server/compression.mjs) It answers in the language saved by the visitor (a cookie holding only the language code), then in the language of the browser. [Visitor language](../server/visitor-language.mjs)

## Token logos and old receipts

Tokens without a published logo use a reviewed list of official images, refreshed by hand with `scripts/refresh-known-logos.mjs`; the others keep their initial. [Logo list](../server/known-logos.json) · [Reader](../server/token-logos.mjs)

A search for failed transactions walks the receipts of the local node, block by block. For the blocks whose receipts the node no longer keeps, it reads a public archive in batches and uses an answer only when it belongs to the block of our own chain. [Transaction walk](../server/transaction-walk.mjs)

## Facts from our own node

The index is the source of history, but a few of its answers are late or rounded. When a local node is configured, the API completes them with values the node states exactly, and returns the index answer unchanged if the node is slow or does not answer:

- ERC-20 symbols in their real case (the price directory writes `KBTC` for `kBTC`) and the fee each DEX pool charges now, including pools whose hook sets the fee per swap. [Chain facts](../server/chain-facts.mjs)
- The balance changes of a recent transaction, which the index fetches only when someone first asks for them. [State balances](../server/state-balances.mjs)
- Filtered transaction lists (failed only, until a date, by type or method), walked over the canonical chain because the index answers them slowly or with empty pages. [Transaction walk](../server/transaction-walk.mjs)

## Usage counter

`/usage` publishes how much the explorer, its data API and its public RPC are used. The site server classifies each request into a catalogue entry (a route name, an API endpoint, an RPC method) or "other" before counting it, so no address, wallet, user agent or full URL is kept, in memory or on disk. Totals are written atomically to one file.

A crawler can read more pages in an hour than all readers in a month, so pages read by programs are a kind of their own and stay out of the headline, the chart and the list of pages. A program is known by what it says it is, or by not asking for a page the way browsers do (`Sec-Fetch-Mode`). Only a name from the list in `server/robots.mjs` is kept. Pages counted before that distinction are shown apart as `mixed`, and the file they came from is kept as `usage.json.before-robots`. [Counter](../server/usage-stats.mjs) · [Robots](../server/robots.mjs) · [Page](../src/Usage.tsx)

## Translations and styles

The entry catalogue combines English source labels, locale dictionaries and feature copy. The locale generator resolves them into JSON under `src/locales/`. The browser starts with English and loads the selected locale on demand. Edit the source dictionaries and run the generator when changing translations. Newer texts live by page family under `src/source-messages/`; a test checks that the ten languages have the same keys and placeholders, and that no text stays in English by accident. [Catalogue](../src/i18n.ts) · [Generator](../scripts/generate-locales.mjs) · [Browser loader](../src/i18n-browser.ts) · [Consistency test](../scripts/catalogue-consistency-test.mjs)

The entry file imports shared tokens, component styles and later responsive corrections in cascade order. Keep rules near the relevant component, and check the current imports before reorganizing CSS. [Stylesheet imports](../src/main.tsx) · [Design system](DESIGN_SYSTEM.md)

## Security decisions

Remote data, RPC responses and media metadata cross trust boundaries. Path allowlists, request limits and chain checks stay with the API handlers. A local node remains distinct from a public indexer. Transaction review, signing and broadcast stay in the browser wallet. Index reads, publishing verified source and submitting a public-label proposal use separate endpoints and flows. [API reference](API.md) · [Security policy](../SECURITY.md)
