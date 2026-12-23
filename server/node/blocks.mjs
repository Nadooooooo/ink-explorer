// Blocks answered from the chain itself. See families.mjs for the contract.
//
// Policy: node-first. Compared field by field with the index (25 rescued mainnet blocks, and 50 of Sepolia):
//   exact from the block alone: hash, height, parent, time, size, gas used and limit and their ratios, base
//     fee, burnt fees (base fee x gas used), transaction count, withdrawals, uncles, nonce, difficulty;
//   exact with the receipts: transaction fees (the L2 execution fee: gas used x effective price, as the
//     index counts it), the tips in `priority_fee`, the reward, and each transaction's result and fee;
//   null here, known to the index only: the number of internal transactions, the L1 batch that carries
//     the block (`optimism`), and the names of contracts.
// The pages show none of the null ones except some names, so asking the index would spend scarce credits
// on what our node states sooner and at any height. Replaced ("reorg") and uncle blocks are left to the
// index: our node keeps the canonical chain only.
import { getAddress, id as topicId } from "ethers";
import { UpstreamHttpError } from "../block-indexing.mjs";
import { receiptFee } from "../canonical-feed.mjs";

export const PAGE_SIZE = 50;
// Our node keeps about 10,000 blocks of receipts; a margin avoids asking for one it is pruning.
const RECENT_RECEIPTS = 9000;
// A record page is written within 2.5 s: receipts that take longer are shown at the next look.
const RECEIPTS_WAIT = 1500;
// Contracts the OP stack puts at the same address on every chain.
const PREDEPLOYS = new Map([
  ["0x4200000000000000000000000000000000000011", "SequencerFeeVault"],
  ["0x4200000000000000000000000000000000000015", "L1Block"],
]);
const TRANSFERS = new Set(["Transfer(address,address,uint256)", "TransferSingle(address,address,address,uint256,uint256)", "TransferBatch(address,address,address,uint256[],uint256[])"].map(topicId));

const isHash = value => typeof value === "string" && /^0x[\da-f]{64}$/i.test(value);
const isAddress = value => typeof value === "string" && /^0x[\da-f]{40}$/i.test(value);
const isQuantity = value => typeof value === "string" && /^0x[\da-f]{1,64}$/i.test(value);
const integer = value => { const number = isQuantity(value) ? Number(BigInt(value)) : NaN; return Number.isSafeInteger(number) ? number : null; };
const decimal = value => isQuantity(value) ? BigInt(value).toString() : null;
const hex = value => `0x${value.toString(16)}`;
const isoTime = seconds => new Date(seconds * 1000).toISOString().replace("Z", "000Z");

/** A block this module can state exactly, or false: a cut or malformed answer is never completed by guesses. */
export function validBlock(block) {
  return Boolean(block) && typeof block === "object" && isHash(block.hash) && isHash(block.parentHash) && isAddress(block.miner)
    && ["number", "timestamp", "gasUsed", "gasLimit", "size"].every(key => integer(block[key]) !== null)
    && (block.baseFeePerGas == null || isQuantity(block.baseFeePerGas)) && Array.isArray(block.transactions);
}

function party(address, contract = null) {
  if (!isAddress(address)) return null;
  const known = PREDEPLOYS.get(address.toLowerCase());
  return { ens_domain_name: null, hash: getAddress(address.toLowerCase()), implementations: [], is_contract: known ? true : contract, is_scam: null,
    is_verified: null, metadata: null, name: known ?? null, private_tags: [], proxy_type: null, public_tags: [], reputation: null, watchlist_names: [] };
}

// Holocene blocks state their own EIP-1559 elasticity: version, denominator (4 bytes), elasticity (4 bytes).
function elasticity(extraData) {
  const match = /^0x0[01][\da-f]{8}([\da-f]{8})(?:[\da-f]{16})?$/i.exec(extraData || "");
  return match ? Number.parseInt(match[1], 16) || null : null;
}

/** One block in the index's shape. `totals` holds the sums of its receipts, when they were read. */
export function blockRow(block, { totals = null, type = "block" } = {}) {
  const gasUsed = BigInt(block.gasUsed), gasLimit = Number(BigInt(block.gasLimit)), factor = elasticity(block.extraData);
  const burnt = block.baseFeePerGas == null ? null : BigInt(block.baseFeePerGas) * gasUsed;
  const fees = totals ? BigInt(totals.fees) : null;
  return {
    base_fee_per_gas: decimal(block.baseFeePerGas),
    burnt_fees: burnt === null ? null : String(burnt),
    burnt_fees_percentage: burnt !== null && fees ? Number(burnt) / Number(fees) * 100 : null,
    difficulty: decimal(block.difficulty),
    gas_limit: decimal(block.gasLimit),
    gas_target_percentage: factor && gasLimit ? (Number(gasUsed) * factor / gasLimit - 1) * 100 : null,
    gas_used: String(gasUsed),
    gas_used_percentage: gasLimit ? Number(gasUsed) / gasLimit * 100 : null,
    hash: block.hash,
    height: integer(block.number),
    internal_transactions_count: null,
    is_pending_update: false,
    miner: party(block.miner),
    nonce: block.nonce ?? null,
    optimism: null,
    parent_hash: block.parentHash,
    priority_fee: totals?.tips ?? null,
    rewards: fees === null || burnt === null ? null : [{ reward: String(fees - burnt), type: "Miner Reward" }],
    size: integer(block.size),
    timestamp: isoTime(integer(block.timestamp)),
    total_difficulty: null,
    transaction_fees: totals?.fees ?? null,
    transactions_count: block.transactions.length,
    type,
    uncles_hashes: Array.isArray(block.uncles) ? block.uncles : [],
    withdrawals_count: Array.isArray(block.withdrawals) ? block.withdrawals.length : null,
    _ink_source: "node",
  };
}

/**
 * What the pages need from a block's receipts, or null when the receipts do not account for the whole block.
 * The gas they add up to must be the gas its header states: that also checks a history provider.
 */
export function readReceipts(block, receipts) {
  if (!Array.isArray(receipts) || receipts.length !== block.transactions.length) return null;
  const byHash = new Map(), base = BigInt(block.baseFeePerGas ?? 0);
  let gas = 0n, fees = 0n, tips = 0n;
  for (const receipt of receipts) {
    if (!receipt || receipt.blockHash !== block.hash || !isHash(receipt.transactionHash) || !isQuantity(receipt.gasUsed) || !isQuantity(receipt.effectiveGasPrice)) return null;
    const used = BigInt(receipt.gasUsed), price = BigInt(receipt.effectiveGasPrice), deposit = receipt.type === "0x7e";
    gas += used; fees += used * price;
    if (!deposit) tips += used * (price - base);
    let fee = null;
    try { fee = receiptFee(receipt)?.value ?? null; } catch { /* A malformed fee part leaves the fee unknown. */ }
    byHash.set(receipt.transactionHash, {
      status: receipt.status === "0x1" ? "ok" : receipt.status === "0x0" ? "error" : null,
      gasUsed: String(used), gasPrice: String(price), fee, contract: isAddress(receipt.contractAddress) ? receipt.contractAddress : null, nonce: integer(receipt.depositNonce),
      burnt: deposit ? null : String(used * base), tip: deposit ? null : String(used * (price - base)),
      transfers: Array.isArray(receipt.logs) && receipt.logs.some(log => TRANSFERS.has(log?.topics?.[0])),
    });
  }
  if (gas !== BigInt(block.gasUsed) || block.transactions.some(tx => !byHash.has(typeof tx === "string" ? tx : tx?.hash))) return null;
  return { totals: { fees: String(fees), tips: String(tips) }, byHash };
}

/** One transaction of a block, in the index's row shape. Without a receipt its result and fee stay unknown. */
export function transactionRow(block, tx, { receipt = null, contract = null, head = null } = {}) {
  const input = typeof tx.input === "string" ? tx.input : "0x", type = integer(tx.type), number = integer(block.number);
  const creation = tx.to == null, called = !creation && (contract ?? input !== "0x"), value = decimal(tx.value);
  const kinds = [value !== null && value !== "0" && "coin_transfer", called && "contract_call", creation && "contract_creation", receipt?.transfers && "token_transfer",
    type === 126 && tx.from?.toLowerCase() === "0xdeaddeaddeaddeaddeaddeaddeaddeaddead0001" && "op_stack_l1_attributes_transaction", type === 4 && "set_code_transaction"].filter(Boolean);
  return {
    authorization_list: [], base_fee_per_gas: decimal(block.baseFeePerGas), block_hash: block.hash, block_number: number,
    confirmation_duration: null, confirmations: head !== null && head >= number ? head - number + 1 : null,
    created_contract: receipt?.contract ? party(receipt.contract, true) : null, decoded_input: null, exchange_rate: null,
    fee: receipt?.fee != null ? { type: "actual", value: receipt.fee } : null, fhe_operations_count: null,
    from: party(tx.from), gas_limit: decimal(tx.gas), gas_price: receipt?.gasPrice ?? decimal(tx.gasPrice), gas_used: receipt?.gasUsed ?? null,
    has_error_in_internal_transactions: null, hash: tx.hash, historic_exchange_rate: null, is_pending_update: false,
    max_fee_per_gas: decimal(tx.maxFeePerGas), max_priority_fee_per_gas: decimal(tx.maxPriorityFeePerGas),
    method: !creation && input.length >= 10 ? input.slice(0, 10) : null, nonce: integer(tx.nonce) ?? receipt?.nonce ?? null, position: integer(tx.transactionIndex),
    priority_fee: receipt?.tip ?? null, raw_input: input,
    result: receipt?.status === "ok" ? "success" : receipt?.status === "error" ? "execution reverted" : null,
    revert_reason: null, status: receipt?.status ?? null, timestamp: isoTime(integer(block.timestamp)), to: party(tx.to, contract),
    token_transfers: null, token_transfers_overflow: null, transaction_burnt_fee: receipt?.burnt ?? null, transaction_tag: null,
    transaction_types: kinds, type, value, _ink_source: "node",
  };
}

export function createBlocksFamily({ chain, live, networkSnapshot, cached, hasCode, receiptsWait = RECEIPTS_WAIT }) {
  // Receipts of a block never change: keep their sums for many blocks, and the rows of the last few read.
  const sums = new Map(), details = new Map(), reading = new Map();
  const keep = (map, key, value, limit) => { map.delete(key); map.set(key, value); if (map.size > limit) map.delete(map.keys().next().value); };

  // A node still catching up states old blocks exactly, but not which block is the last one.
  async function ready() {
    const network = live().network ?? await networkSnapshot();
    return Boolean(network?.online && network.synced);
  }

  function remember(block, receipts) {
    const read = readReceipts(block, receipts);
    if (read) { keep(sums, block.hash, read.totals, 5000); keep(details, block.hash, read.byHash, 60); }
    return read;
  }

  /** The receipts of one block, from our node or from history. Null when they cannot be had in time. */
  async function receiptsOf(block) {
    if (!block.transactions.length) return readReceipts(block, []);
    if (sums.has(block.hash) && details.has(block.hash)) return { totals: sums.get(block.hash), byHash: details.get(block.hash) };
    let job = reading.get(block.hash);
    if (!job) {
      job = chain.read("eth_getBlockReceipts", [block.hash]).then(value => remember(block, value)).catch(() => null).finally(() => reading.delete(block.hash));
      reading.set(block.hash, job);
    }
    let timer;
    // The read goes on after the wait, so that the next look finds it done.
    const late = new Promise(resolve => { timer = setTimeout(resolve, receiptsWait, null); });
    try { return await Promise.race([job, late]); } finally { clearTimeout(timer); }
  }

  async function readRange(top, count, signal) {
    const calls = Array.from({ length: count }, (_, index) => ["eth_getBlockByNumber", [hex(top - index), false]]);
    // Blocks read while the chain replaces some of them may not follow each other: read once more, then give up.
    for (let attempt = 0; attempt < 2; attempt++) {
      const blocks = await chain.batch(calls, signal);
      if (blocks.every((block, index) => validBlock(block) && integer(block.number) === top - index && (!index || blocks[index - 1].parentHash === block.hash))) return blocks;
    }
    return null;
  }

  // Fees of a list are only read from our own node: a page of old blocks never costs a provider 50 calls.
  async function fillSums(blocks, head, signal) {
    const missing = blocks.filter(block => block.transactions.length && !sums.has(block.hash) && integer(block.number) > head - RECENT_RECEIPTS);
    for (let index = 0; index < missing.length; index += 10) {
      const part = missing.slice(index, index + 10);
      const answers = await chain.batch(part.map(block => ["eth_getBlockReceipts", [block.hash]]), signal).catch(() => []);
      part.forEach((block, at) => { const read = readReceipts(block, answers[at]); if (read) keep(sums, block.hash, read.totals, 5000); });
    }
  }

  async function list(params, signal) {
    const type = params.get("type"), cursor = params.get("block_number");
    if (type && type !== "block") return undefined;
    if (cursor !== null && !/^\d{1,15}$/.test(cursor)) throw new UpstreamHttpError(422);
    if (cursor === null && !await ready()) return undefined;
    // A page below a cursor does not change; the newest page is read again after two seconds.
    return cached(`node-blocks:${cursor ?? "head"}`, cursor === null ? 2000 : 30000, async () => {
      const head = integer(await chain.local("eth_blockNumber", [], signal));
      if (head === null) throw new Error("Malformed RPC answer");
      const top = cursor === null ? head : Math.min(head, Number(cursor) - 1);
      if (top < 0) return { items: [], next_page_params: null };
      const blocks = await readRange(top, Math.min(PAGE_SIZE, top + 1), signal);
      if (!blocks) throw new Error("Incomplete block range");
      await fillSums(blocks, head, signal);
      const last = integer(blocks.at(-1).number);
      return { items: blocks.map(block => blockRow(block, { totals: block.transactions.length ? sums.get(block.hash) ?? null : { fees: "0", tips: "0" } })),
        next_page_params: last > 0 ? { block_number: last } : null };
    });
  }

  /** The block asked for, undefined when our node cannot tell, or a plain 404 for a height not reached yet. */
  async function find(id, full, signal) {
    if (isHash(id)) {
      const block = await chain.local("eth_getBlockByHash", [id, full], signal);
      // A hash our node does not hold may be a replaced block, which the index remembers.
      return validBlock(block) && block.hash.toLowerCase() === id.toLowerCase() ? block : undefined;
    }
    const height = Number(id);
    const block = Number.isSafeInteger(height) ? await chain.local("eth_getBlockByNumber", [hex(height), full], signal) : null;
    if (block === null) {
      if (!await ready()) return undefined;
      const head = integer(await chain.local("eth_blockNumber", [], signal));
      if (head !== null && height > head) throw new UpstreamHttpError(404);
      return undefined;
    }
    return validBlock(block) && integer(block.number) === height ? block : undefined;
  }

  async function detail(id, signal) {
    const block = await find(id, false, signal);
    if (!block) return undefined;
    const [canonical, receipts] = await Promise.all([
      isHash(id) ? chain.local("eth_getBlockByNumber", [block.number, false], signal) : block, receiptsOf(block)]);
    if (!isHash(canonical?.hash)) return undefined;
    return blockRow(block, { totals: receipts?.totals ?? null, type: canonical.hash === block.hash ? "block" : "reorg" });
  }

  async function transactions(id, params, signal) {
    const cursor = params.get("index");
    if (cursor !== null && !/^\d{1,9}$/.test(cursor)) throw new UpstreamHttpError(422);
    const block = await find(id, true, signal);
    if (!block) return undefined;
    if (block.transactions.some((tx, index) => !tx || !isHash(tx.hash) || !isAddress(tx.from) || tx.to != null && !isAddress(tx.to) || integer(tx.transactionIndex) !== index)) return undefined;
    // In the order of the block, as the index gives them; the cursor is the last position shown.
    const from = cursor === null ? 0 : Number(cursor) + 1, page = block.transactions.slice(from, from + PAGE_SIZE);
    const targets = [...new Set(page.filter(tx => tx.to).map(tx => tx.to.toLowerCase()))];
    const [receipts, codes] = await Promise.all([receiptsOf(block), Promise.all(targets.map(address => PREDEPLOYS.has(address) ? true : hasCode(address).catch(() => null)))]);
    const contracts = new Map(targets.map((address, index) => [address, codes[index]])), state = live();
    return { items: page.map(tx => transactionRow(block, tx, { receipt: receipts?.byHash.get(tx.hash) ?? null, contract: tx.to ? contracts.get(tx.to.toLowerCase()) : null,
      head: Number.isSafeInteger(state.head) ? state.head : null })),
      next_page_params: from + PAGE_SIZE < block.transactions.length ? { block_number: integer(block.number), index: from + PAGE_SIZE - 1 } : null };
  }

  const path = /^blocks(?:\/(\d+|0x[\da-f]{64})(\/transactions)?)?$/i;
  return { name: "blocks", policy: "node-first", match: suffix => path.test(suffix),
    answer: async ({ suffix, params, signal }) => {
      const [, id, rows] = path.exec(suffix) || [];
      try { return await (!id ? list(params, signal) : rows ? transactions(id, params, signal) : detail(id, signal)); }
      catch (error) {
        // "No such block" and "wrong cursor" are answers; a node that fails leaves the request to the index.
        if (error instanceof UpstreamHttpError) throw error;
        return undefined;
      }
    } };
}
