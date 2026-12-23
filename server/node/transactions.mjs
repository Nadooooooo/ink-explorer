// Transactions answered from the chain itself. See families.mjs for the contract.
//
// The node states every transaction body at any height, and the receipts of about the last 10,000
// blocks; older receipts come from the history providers. Internal calls, execution traces and state
// changes need a tracing node: neither ours nor any provider traces (asked on 2026-12-23), so those
// paths are not matched here and the page says that only the index knows them.
import { UpstreamHttpError } from "../block-indexing.mjs";
import { checksum } from "../canonical-feed.mjs";
import { decodeSymbol } from "../chain-facts.mjs";
import { blockIdentity, integer, quantity, same, settledReceipt } from "../transaction-core.mjs";
import { blockHeader, lastBlockAt } from "../transaction-walk.mjs";
import { ChainUnavailableError, createChainScan, currentHead } from "./chain-scan.mjs";
import { decodeEvent, logTransfers, logUserOperation, transferKind, transferStandard, transferTopics } from "./event-logs.mjs";
import { createPartyBook, party } from "./parties.mjs";
import { LOG_WINDOW } from "./token-universe.mjs";

const PAGE = 50;
const STANDARDS = ["ERC-20", "ERC-721", "ERC-1155"];
const TRANSACTION = /^transactions\/(0x[\da-f]{64})(?:\/(logs|token-transfers))?$/i;
const OPERATIONS = "proxy/account-abstraction/operations";
const hex = value => `0x${value.toString(16)}`;
const iso = seconds => new Date(seconds * 1000).toISOString();
const text = value => { const amount = quantity(value); return amount === null ? null : String(amount); };

// The first transaction of every block: the protocol itself writes the L1 attributes into L1Block.
const L1_ATTRIBUTES_SENDER = "0xdeaddeaddeaddeaddeaddeaddeaddeaddead0001", L1_BLOCK = "0x4200000000000000000000000000000000000015";
const L1_ATTRIBUTES = { "0x015d8eb9": "setL1BlockValues", "0x440a5e20": "setL1BlockValuesEcotone", "0x098999be": "setL1BlockValuesIsthmus", "0x3db6be2b": "setL1BlockValuesJovian" };
const isL1Attributes = tx => quantity(tx.type) === 126n && same(tx.from, L1_ATTRIBUTES_SENDER) && same(tx.to, L1_BLOCK);
// A selector alone is not a name. Sent to a token of a known standard, it is the function of that standard.
const TOKEN_METHODS = {
  "ERC-20": { "0xa9059cbb": "transfer", "0x23b872dd": "transferFrom", "0x095ea7b3": "approve" },
  "ERC-721": { "0x42842e0e": "safeTransferFrom", "0xb88d4fde": "safeTransferFrom", "0x23b872dd": "transferFrom", "0x095ea7b3": "approve", "0xa22cb465": "setApprovalForAll" },
  "ERC-1155": { "0xf242432a": "safeTransferFrom", "0x2eb2c2d6": "safeBatchTransferFrom", "0xa22cb465": "setApprovalForAll" },
};
function methodOf(tx, tokens) {
  if (typeof tx.input !== "string" || tx.input.length < 10 || tx.to === null) return null;
  const selector = tx.input.slice(0, 10).toLowerCase();
  return isL1Attributes(tx) && L1_ATTRIBUTES[selector] || TOKEN_METHODS[tokens.get(tx.to.toLowerCase())?.type]?.[selector] || selector;
}

/** A page position from the parameters of the index: both parts, or neither. undefined: not understood. */
function position(params, names) {
  const values = names.map(name => params.get(name));
  if (values.every(value => value === null)) return null;
  return values.every(value => /^\d{1,15}$/.test(value ?? "")) ? values.map(Number) : undefined;
}
const only = (params, names) => [...params.keys()].every(key => names.includes(key));
function standardsOf(params) {
  const wanted = params.get("type") ? params.get("type").split(",").map(value => value.trim()) : STANDARDS;
  return wanted.every(value => STANDARDS.includes(value)) ? wanted : null;
}

export function createTransactionsFamily({ chain, chainId, tokens, communityTags, cached = (_key, _ttl, load) => load(), now = Date.now }) {
  const scan = createChainScan({ chain, chainId, now });
  const book = createPartyBook({ chain, tokens, communityTags, now });
  const pastReceipts = new Map();

  /** One transaction in its canonical block, with its receipt when any source has it. */
  async function included(id, signal) {
    const read = async () => {
      const [head, [tx, recent]] = await Promise.all([currentHead({ chain, chainId, now }, signal),
        chain.batch([["eth_getTransactionByHash", [id]], ["eth_getTransactionReceipt", [id]]], signal)]);
      if (tx === null) throw new UpstreamHttpError(404);
      if (tx instanceof Error || !same(tx.hash, id)) throw new ChainUnavailableError();
      if (tx.blockHash == null) return { head, tx, block: null, receipt: null };
      const number = integer(tx.blockNumber), at = integer(tx.transactionIndex);
      const block = number === null || at === null ? null : await chain.local("eth_getBlockByNumber", [tx.blockNumber, false], signal), identity = blockIdentity(block);
      // The node knows transactions of abandoned blocks too: only the block now at this height counts.
      if (!identity || identity.number !== number || !same(identity.hash, tx.blockHash) || !same(block.transactions?.[at], id)) return null;
      const proven = value => { try { return value && !(value instanceof Error) && settledReceipt(tx, value, identity, at) && Array.isArray(value.logs) ? value : null; } catch { return null; } };
      const key = `${id}:${identity.hash}`;
      let receipt = proven(recent) || pastReceipts.get(key) || null;
      if (!receipt) {
        receipt = proven(await chain.history("eth_getTransactionReceipt", [id], signal).catch(() => null));
        if (receipt && receipt.logs.length <= 1000) { pastReceipts.set(key, receipt); if (pastReceipts.size > 300) pastReceipts.delete(pastReceipts.keys().next().value); }
      }
      const checked = blockIdentity(await chain.local("eth_getBlockByNumber", [tx.blockNumber, false], signal));
      return checked && checked.hash === identity.hash ? { head, tx, block, receipt } : null;
    };
    // A second reading settles a reorganization that crossed the first one.
    const found = await read() || await read();
    if (!found) throw new ChainUnavailableError();
    return found;
  }

  /** The index's transaction object. `settled` is null while the result is unknown: then so are fee and status. */
  function record({ tx, block, receipt, head }, parties, known) {
    const identity = blockIdentity(block), at = integer(tx.transactionIndex);
    let settled = null;
    try { settled = block && receipt ? settledReceipt(tx, receipt, identity, at) : null; } catch { /* an unexpected receipt proves nothing */ }
    const who = hash => hash ? parties.get(hash.toLowerCase()) || party(hash) : null;
    const type = integer(tx.type), deposit = type === 126, to = tx.to ? who(tx.to) : null, value = text(tx.value), nonce = integer(deposit ? receipt?.depositNonce ?? tx.nonce : tx.nonce);
    const base = quantity(block?.baseFeePerGas), kinds = [];
    if (value !== null && value !== "0") kinds.push("coin_transfer");
    if (to?.is_contract) kinds.push("contract_call");
    if (tx.to === null) kinds.push("contract_creation");
    if (settled && receipt.logs.some(log => transferStandard(log))) kinds.push("token_transfer");
    if (isL1Attributes(tx)) kinds.push("op_stack_l1_attributes_transaction");
    const fees = settled && !deposit && base !== null && settled.price >= base;
    return {
      _ink_source: "node",
      hash: tx.hash, type, status: settled ? settled.status === 1n ? "ok" : "error" : block ? null : "pending",
      result: settled ? settled.status === 1n ? "success" : "execution reverted" : block ? "confirmed" : "pending",
      block_number: identity?.number ?? null, block_hash: identity?.hash ?? null, timestamp: identity ? iso(identity.timestamp) : null, position: at,
      confirmations: identity ? Math.max(0, head.number - identity.number) : 0, confirmation_duration: null,
      from: who(tx.from), to, created_contract: settled && receipt.contractAddress ? { ...who(receipt.contractAddress), is_contract: true } : null,
      value, nonce, method: methodOf(tx, known), raw_input: tx.input, decoded_input: null, transaction_types: kinds,
      gas_limit: text(tx.gas), gas_used: settled ? String(settled.gas) : null, gas_price: settled ? String(settled.price) : null, fee: settled?.fee ?? null,
      max_fee_per_gas: deposit || type < 2 ? null : text(tx.maxFeePerGas), max_priority_fee_per_gas: deposit || type < 2 ? null : text(tx.maxPriorityFeePerGas),
      base_fee_per_gas: base === null ? null : String(base),
      transaction_burnt_fee: fees ? String(base * settled.gas) : null, priority_fee: fees ? String((settled.price - base) * settled.gas) : null,
      l1_fee: settled ? text(receipt.l1Fee) : null, l1_gas_price: settled ? text(receipt.l1GasPrice) : null, l1_gas_used: settled ? text(receipt.l1GasUsed) : null,
      l1_fee_scalar: null, da_footprint_gas_scalar: settled ? text(receipt.daFootprintGasScalar) : null,
      authorization_list: type === 4 ? null : [], revert_reason: null, has_error_in_internal_transactions: null, fhe_operations_count: null,
      token_transfers: null, token_transfers_overflow: null, op_withdrawals: null, transaction_tag: null, exchange_rate: null, historic_exchange_rate: null,
      // The index is not coming with more: this record is final unless its result is still missing.
      is_pending_update: Boolean(block) && !settled,
    };
  }
  const records = async (items, signal) => {
    const [parties, known] = await Promise.all([book.describe(items.flatMap(({ tx, receipt }) => [tx.from, tx.to, receipt?.contractAddress]), signal), book.knownTokens()]);
    return items.map(item => record(item, parties, known));
  };

  async function detail(id, signal) {
    const found = await included(id, signal), [value] = await records([found], signal);
    return found.block && !found.receipt ? { ...value, _ink_receipt: "unavailable" } : value;
  }
  /** The tabs of a transaction read its receipt; without it they cannot say "none". */
  async function settledDetail(id, signal) {
    const found = await included(id, signal);
    if (found.block && !found.receipt) throw new ChainUnavailableError("oldResultsUnavailable");
    return found;
  }

  async function logs(id, params, signal) {
    const after = position(params, ["block_number", "index"]);
    if (after === undefined || !only(params, ["block_number", "index", "items_count"])) return undefined;
    const { tx, block, receipt } = await settledDetail(id, signal);
    if (!block) return { items: [], next_page_params: null };
    const rest = receipt.logs.filter(log => !after || integer(log.logIndex) > after[1]), page = rest.slice(0, PAGE);
    const parties = await book.describe([tx.to, ...page.map(log => log.address)], signal), identity = blockIdentity(block);
    const who = hash => hash ? parties.get(hash.toLowerCase()) || party(hash) : null;
    return {
      items: page.map(log => ({
        _ink_source: "node", address: who(log.address), block_hash: identity.hash, block_number: identity.number, block_timestamp: iso(identity.timestamp),
        data: log.data, decoded: decodeEvent(log), index: integer(log.logIndex), smart_contract: who(tx.to || receipt.contractAddress),
        topics: Array.from({ length: 4 }, (_, index) => log.topics[index] ?? null), transaction_hash: tx.hash,
      })),
      next_page_params: rest.length > page.length ? { block_number: identity.number, index: integer(page.at(-1).logIndex) } : null,
    };
  }

  /** The index's token object: from the shared list, else the three facts the contract states. */
  async function describeTokens(wanted, signal) {
    const found = new Map(), unknown = [];
    await Promise.all([...wanted].map(async ([address, standard]) => {
      const token = await Promise.resolve().then(() => tokens.get(address)).catch(() => null);
      if (token) found.set(address, { ...token, type: standard }); else unknown.push(address);
    }));
    const answers = unknown.length ? await chain.batch(unknown.flatMap(to => ["0x06fdde03", "0x95d89b41", "0x313ce567"].map(data => ["eth_call", [{ to, data }, "latest"]])), signal).catch(() => []) : [];
    unknown.forEach((address, index) => {
      const [name, symbol, decimals] = answers.slice(index * 3, index * 3 + 3), standard = wanted.get(address);
      const places = typeof decimals === "string" && /^0x[\da-f]{64}$/i.test(decimals) && BigInt(decimals) <= 255n ? String(BigInt(decimals)) : null;
      found.set(address, { name: decodeSymbol(name), symbol: decodeSymbol(symbol), decimals: standard === "ERC-20" ? places : null, type: standard });
    });
    return new Map([...found].map(([address, token]) => [address, {
      address_hash: checksum(address), name: null, symbol: null, decimals: null, type: null, icon_url: null, exchange_rate: null, total_supply: null, holders_count: null,
      circulating_market_cap: null, circulating_supply: null, volume_24h: null, reputation: null, ui_multiplier: null, new_ui_multiplier: null, ui_multiplier_effective_at: null, ...token,
    }]));
  }
  async function transferRows(movements, signal) {
    // One contract could emit events of two standards: each row keeps the standard of its own event.
    const byStandard = new Map(await Promise.all(STANDARDS.map(async standard => {
      const wanted = new Map(movements.filter(item => item.standard === standard).map(({ log }) => [log.address.toLowerCase(), standard]));
      return [standard, wanted.size ? await describeTokens(wanted, signal) : new Map()];
    })));
    const parties = await book.describe(movements.flatMap(item => [item.from, item.to]), signal);
    return movements.map(item => {
      const token = byStandard.get(item.standard).get(item.log.address.toLowerCase());
      return {
        _ink_source: "node", block_hash: item.blockHash, block_number: item.blockNumber, from: parties.get(item.from.toLowerCase()), to: parties.get(item.to.toLowerCase()),
        log_index: integer(item.log.logIndex), token_transfer_batch_index: item.batchIndex, method: item.method, timestamp: item.timestamp, token, token_type: item.standard,
        total: item.standard === "ERC-20" ? { decimals: token.decimals, ui_multiplier: null, value: item.value }
          : item.standard === "ERC-721" ? { token_id: item.tokenId, token_instance: null } : { decimals: token.decimals, token_id: item.tokenId, token_instance: null, value: item.value },
        transaction_hash: item.hash, type: transferKind(item),
      };
    });
  }
  const TRANSFER_CURSOR = ["block_number", "index", "index_in_batch"];
  /** The position after a movement. A batch can be cut between two of its ids. */
  const transferCursor = item => ({ block_number: item.blockNumber, index: integer(item.log.logIndex), index_in_batch: item.batchIndex ?? 0 });
  /** `index_in_batch` may be missing: the index names only the log. The whole log is then behind the reader. */
  function transferPosition(params, wholeLog) {
    const place = position(params, ["block_number", "index"]);
    if (!place) return place;
    const batch = params.get("index_in_batch");
    return batch === null ? [...place, wholeLog] : /^\d{1,15}$/.test(batch) ? [...place, Number(batch)] : undefined;
  }

  async function transactionTransfers(id, params, signal) {
    const standards = standardsOf(params), after = transferPosition(params, Infinity);
    if (!standards || after === undefined || !only(params, [...TRANSFER_CURSOR, "type", "items_count"])) return undefined;
    const { tx, block, receipt } = await settledDetail(id, signal);
    if (!block) return { items: [], next_page_params: null };
    const identity = blockIdentity(block), method = methodOf(tx, await book.knownTokens());
    const all = receipt.logs.flatMap(log => logTransfers(log).map(item => ({ ...item, log, hash: tx.hash, method, blockHash: identity.hash, blockNumber: identity.number, timestamp: iso(identity.timestamp) })))
      .filter(item => standards.includes(item.standard) && (!after || integer(item.log.logIndex) > after[1] || integer(item.log.logIndex) === after[1] && (item.batchIndex ?? 0) > after[2]));
    const page = all.slice(0, PAGE);
    return { items: await transferRows(page, signal), next_page_params: all.length > PAGE ? transferCursor(page.at(-1)) : null };
  }

  // Every token movement, newest first, in the blocks whose event logs our node keeps. `_ink_window`
  // tells the page to say so: the end of this list is not the beginning of the chain.
  async function recentTransfers(params, signal) {
    const standards = standardsOf(params), before = transferPosition(params, -1);
    if (!standards || before === undefined || !only(params, [...TRANSFER_CURSOR, "type", "items_count"])) return undefined;
    // Kept as the list of transactions is: the newest page for two seconds, a deep one longer.
    return cached(`node:token-transfers?${params}`, before ? 30000 : 2000, () => readRecentTransfers(standards, before, signal));
  }
  async function readRecentTransfers(standards, before, signal) {
    const head = await currentHead({ chain, chainId, now }, signal);
    let height = Math.min(head.number, before ? before[0] : Infinity), size = 10, reads = 0, ended = false, floor = Math.max(0, head.number - LOG_WINDOW + 1);
    const movements = [];
    while (height >= floor && movements.length <= PAGE && reads < 12 && !ended) {
      const from = Math.max(floor, height - size + 1);
      let found;
      reads++;
      try { found = await chain.local("eth_getLogs", [{ fromBlock: hex(from), toBlock: hex(height), topics: [transferTopics(standards)] }], signal); }
      catch (error) {
        if (!chain.pruned(error)) throw error;
        // This stretch crosses the edge of what the node keeps: take what is left of it, then stop.
        if (size === 1) ended = true; else size = Math.max(1, Math.floor(size / 4));
        continue;
      }
      if (!Array.isArray(found)) throw new ChainUnavailableError();
      movements.push(...found.flatMap(log => (log.removed ? [] : logTransfers(log)).map(item => ({ ...item, log, hash: log.transactionHash, blockHash: log.blockHash, blockNumber: integer(log.blockNumber) })))
        .filter(item => standards.includes(item.standard) && item.blockNumber !== null && integer(item.log.logIndex) !== null)
        .filter(item => !before || item.blockNumber < before[0] || integer(item.log.logIndex) < before[1] || integer(item.log.logIndex) === before[1] && (item.batchIndex ?? 0) < before[2])
        .sort((a, b) => b.blockNumber - a.blockNumber || integer(b.log.logIndex) - integer(a.log.logIndex) || (b.batchIndex ?? 0) - (a.batchIndex ?? 0)));
      height = from - 1;
      size = Math.min(500, movements.length ? Math.max(size, 10) * 2 : size * 4);
    }
    const page = movements.slice(0, PAGE);
    // The block gives the moment and the calldata, and proves that the logs are of the current chain.
    const heights = [...new Set(page.map(item => item.blockNumber))], known = await book.knownTokens();
    const blocks = new Map((await chain.batch(heights.map(number => ["eth_getBlockByNumber", [hex(number), true]]), signal)).map((block, index) => [heights[index], block]));
    for (const item of page) {
      const block = blocks.get(item.blockNumber), identity = blockIdentity(block), tx = block?.transactions?.find(value => same(value?.hash, item.hash));
      if (!identity || !tx || !same(identity.hash, item.blockHash)) throw new ChainUnavailableError();
      item.timestamp = iso(identity.timestamp); item.method = methodOf(tx, known);
    }
    if (ended) floor = height + 1;
    const oldest = blockIdentity(await chain.local("eth_getBlockByNumber", [hex(Math.min(floor, head.number)), false], signal).catch(() => null));
    const next = movements.length > PAGE ? transferCursor(page.at(-1)) : ended || height < floor ? null : { block_number: height + 1, index: 0, index_in_batch: 0 };
    return { items: await transferRows(page, signal), next_page_params: next,
      _ink_window: { from_block: floor, to_block: head.number, blocks: head.number - floor + 1, from_timestamp: oldest ? iso(oldest.timestamp) : null } };
  }

  async function operations(params, signal) {
    const id = params.get("transaction_hash");
    if (!/^0x[\da-f]{64}$/i.test(id || "") || !only(params, ["transaction_hash"])) return undefined;
    const { tx, block, receipt } = await settledDetail(id.toLowerCase(), signal);
    const found = block ? receipt.logs.map(logUserOperation).map((item, index) => item && { ...item, entry: receipt.logs[index].address }).filter(item => item !== null) : [];
    if (found.includes(undefined)) return undefined;
    const parties = await book.describe(found.flatMap(item => [item.sender, item.entry]), signal), identity = blockIdentity(block);
    return {
      items: found.map(item => ({ _ink_source: "node", hash: item.hash, transaction_hash: tx.hash, block_number: String(identity.number), timestamp: iso(identity.timestamp), status: item.success, fee: item.fee,
        address: parties.get(item.sender.toLowerCase()), entry_point: parties.get(item.entry.toLowerCase()), entry_point_version: item.version, exchange_rate: null, historic_exchange_rate: null })),
      next_page_params: null,
    };
  }

  /** What each filter of the list means on the chain; null when the node cannot honour one of them exactly. */
  function listFilter(params) {
    if (!only(params, ["block_number", "index", "items_count", "filter", "type", "method"]) || params.has("filter") && params.get("filter") !== "validated") return null;
    const types = (params.get("type") || "").split(",").filter(Boolean), methods = (params.get("method") || "").toLowerCase().split(",").filter(Boolean);
    if (types.some(type => !["coin_transfer", "contract_creation"].includes(type)) || methods.some(method => !/^0x[\da-f]{8}$/.test(method))) return null;
    if (!types.length && !methods.length) return {};
    return { test: tx => (!types.length || types.includes("contract_creation") && tx.to === null || types.includes("coin_transfer") && (quantity(tx.value) ?? 0n) > 0n) &&
      (!methods.length || tx.to !== null && methods.includes(String(tx.input).slice(0, 10).toLowerCase())) };
  }
  async function list(params, signal) {
    const place = position(params, ["block_number", "index"]), filter = listFilter(params);
    if (place === undefined || !filter) return undefined;
    // Many readers open the same page: the newest one is read again after two seconds, a deep one stays longer.
    return cached(`node:transactions?${params}`, place ? 30000 : 2000, async () => {
      const page = await scan.page({ head: await currentHead({ chain, chainId, now }, signal), before: place && { block_number: place[0], transaction_index: place[1] }, limit: PAGE, ...filter, softDeadline: now() + 8000, signal });
      return { items: await records(page.items.map(item => ({ ...item, head: page.head })), signal), next_page_params: page.next && (page.items.length === PAGE ? { block_number: integer(page.items.at(-1).block.number), index: integer(page.items.at(-1).tx.transactionIndex) }
        : { block_number: page.next.block_number, index: page.next.transaction_index }) };
    });
  }

  return {
    name: "transactions", policy: "index-first",
    // The global list of token transfers is a recent window here; the index knows all of it.
    partial: suffix => suffix === "token-transfers",
    match: suffix => suffix === "transactions" || suffix === "token-transfers" || suffix === OPERATIONS || TRANSACTION.test(suffix),
    async answer({ suffix, params, signal }) {
      if (suffix === "transactions") return list(params, signal);
      if (suffix === "token-transfers") return recentTransfers(params, signal);
      if (suffix === OPERATIONS) return operations(params, signal);
      const [, hash, section] = TRANSACTION.exec(suffix), id = hash.toLowerCase();
      if (section === "logs") return logs(id, params, signal);
      if (section === "token-transfers") return transactionTransfers(id, params, signal);
      return [...params].length ? undefined : detail(id, signal);
    },

    /** Names for the live feed and for rows read from the node: a map from lowercase address to address object. */
    describe: book.describe,

    /**
     * The transaction search without the index: `test` reads a block body, `settle` a result. Positions,
     * dates and bounds are those of createTransactionWalk, so a cursor means the same in both.
     */
    async search({ before = null, from = "", to = "", test, settle, topics, archive, limit = 25, softDeadline, signal }) {
      const head = await currentHead({ chain, chainId, now }, signal), header = blockHeader((method, params) => chain.local(method, params, signal));
      const first = to ? await lastBlockAt(header, Math.floor(Date.parse(to) / 1000), head) : head.number;
      const last = from ? await lastBlockAt(header, Math.ceil(Date.parse(from) / 1000) - 1, head) + 1 : 0;
      const page = await scan.page({ head, before, first, last, limit, test, settle, topics, archive, softDeadline, signal });
      return { items: await records(page.items.map(item => ({ ...item, head })), signal), next: page.next };
    },
  };
}
