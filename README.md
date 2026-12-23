# Ink Explorer

Ink Explorer is an independent, open source explorer for Ink Mainnet and Ink Sepolia. Look up blocks, transactions, addresses, contracts, tokens and NFTs. What the chain can state is read from our own Ink nodes; history that only an index keeps comes from Blockscout.

Choose a network to start exploring, or use the guide on the home page to learn how to read a block, transaction or address. [Ink Mainnet](https://inkexplorer.xyz/) · [Ink Sepolia](https://inkexplorer.xyz/testnet/) · [Explorer guide](https://inkexplorer.xyz/#home-guide-title)

## Quick start

Use Node.js 24 for the validated setup. Node.js 22 is supported from 22.19 onward. Install the development dependencies and the Chromium version managed by Playwright before building.

```bash
npm ci --include=dev
npm exec -- playwright-core install chromium
npm run build
HOST=127.0.0.1 npm start
```

Open `http://127.0.0.1:4188`. On Linux, use `npm exec -- playwright-core install --with-deps chromium` at the browser installation step if Chromium needs system libraries. Some browser tests and Lighthouse use Google Chrome at `/usr/bin/google-chrome`. [Test requirements](docs/TEST_PROTOCOL.md)

The build generates the browser language catalogues and prerenders localized page shells. The server reads `.env` if the file exists. Use the checked-in examples to configure a second worker for Sepolia, a public HTTPS origin or optional OP-Reth and OP Node endpoints. [Configuration and Sepolia setup](docs/FORKING.md)

No node and no key are needed to start, but they decide what the pages can show. An Ink node gives live blocks, transactions, balances, known tokens and contract calls. A free Blockscout API key gives full address history, holders, internal calls and search among every name; install it with `ops/set-blockscout-key.sh`. Without either, those sections say that their source is not answering. [What works with a node, with a key, and with neither](docs/FORKING.md#what-works-with-a-node-with-a-key-and-with-neither)

### Run it without a node

The commands above are enough: Node.js, npm and the default public sources. If another program already listens on the default node ports, point the local addresses at a port that refuses connections, so that the explorer never reads it:

```bash
INK_RPC=http://127.0.0.1:4999 INK_RPC_WS=ws://127.0.0.1:4999 \
INK_OP_NODE_RPC=http://127.0.0.1:4999 INK_METRICS_URL=http://127.0.0.1:4999/metrics \
INK_L1_FAILOVER_STATUS=http://127.0.0.1:4999/readyz \
HOST=127.0.0.1 npm start
```

What you see on Ink Mainnet with neither a node nor a key:

| Works | Says that its source is missing |
| --- | --- |
| Home page and guides, statistics charts, liquidity pools, applications, verified contracts and their source from Sourcify, contract reads through the public Ink RPC, developer page | Latest blocks and transactions, block, transaction and address pages, token lists, gas estimates, live updates |

Open **Charts & stats → Network** (`/network`). "Ink Mainnet node unavailable", "Unavailable" next to "Our own Ink node" and "N/A" for the heads are expected: they describe the machine that runs the explorer, not Ink. To tell a missing node from a fault of the site:

- `curl http://127.0.0.1:4188/api/health` answers `"ok":true`: the site itself runs.
- `curl http://127.0.0.1:4188/api/sources` answers `"online":false` under `node` when no node is reachable, and `"state":"closed"` under `index` when the Blockscout index refuses this explorer. Sections that need them then show "Data temporarily unavailable" or name the source that is not answering.
- A blank page, a script error in the browser console, or an error in a section whose source is available is a fault: please report it.

`/testnet` answers "Testnet explorer temporarily unavailable" until a second worker runs. [Sepolia setup](docs/FORKING.md)

## What you can explore

- Browse blocks, transactions, transfers, logs, traces and address activity with cursor pagination.
- Inspect token holders, NFTs, DEX pools, proxy implementations, verified source and contract ABIs.
- Follow OP Stack bridge activity, ERC-4337 user operations and statistics. Export the displayed data as CSV.
- Search the Ink Ecosystem catalogue by name or category and open an application's website for the selected network. [Mainnet apps](https://inkexplorer.xyz/apps) · [Sepolia apps](https://inkexplorer.xyz/testnet/apps)
- Read and simulate contract calls. Transaction signing and broadcast happen in the user's wallet.
- Use ten interface languages, including an Arabic right-to-left layout. Share pages with route-specific metadata and canonical links.

Market figures are third-party estimates. The network panel identifies local node observations, and the UI shows the age of fallback index data.

## Develop and validate

Run `npm test` for TypeScript checks, deterministic data tests and the production build. Run the suites relevant to your change against a local instance. The full release campaign also uses browser engines, real network data and local nodes. [Contributor guide](CONTRIBUTING.md) · [Release test protocol](docs/TEST_PROTOCOL.md)

See the source map for routing, layouts, translations, API and WebSocket behavior. [Documentation index](docs/README.md) · [Architecture](docs/ARCHITECTURE.md) · [API reference](docs/API.md)

Use the security policy for vulnerability reports and read the code of conduct before contributing. [Security policy](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

The code is available under the MIT License. The Ink mark and bundled fonts have their own notices. [MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
