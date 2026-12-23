// Transactions read back from the head, or from a position, over the block bodies of our own node.
// The node has every body at any height, so a page can be as deep as the chain. Results (status,
// fee, events) come from receipts: ours for recent blocks, a history provider's for older ones, and
// only for the blocks that hold a row of the page, unless the search is about the result itself.
import { blockIdentity } from "../transaction-core.mjs";
import { nodeReadiness } from "../node-readiness.mjs";
import { integer, isHash, quantity, same, toHex } from "../chain-values.mjs";

/** Above every position in a block: "start with the whole block". */
export const BLOCK_TOP = 999999;

/** The node or the providers could not answer now. The message is a message key of the site. */
export class ChainUnavailableError extends Error {
  constructor(message = "Data source unavailable") { super(message); this.name = "ChainUnavailableError"; }
}

/** The newest block, only while our node follows the chain: a node left behind would show an old head as new. */
export async function currentHead({ chain, chainId, now = Date.now }, signal) {
  const [id, sync, latest] = await chain.batch([["eth_chainId"], ["eth_syncing"], ["eth_getBlockByNumber", ["latest", false]]], signal);
  const head = blockIdentity(latest);
  if (!head || sync instanceof Error || quantity(id) !== BigInt(chainId) || !nodeReadiness({ chain: id, expectedChainId: chainId, sync, block: latest, now: now() }).synced) throw new ChainUnavailableError();
  return head;
}

const wholeBlock = (block, height) => blockIdentity(block)?.number === height && Array.isArray(block.transactions) &&
  block.transactions.every((tx, position) => tx && typeof tx === "object" && isHash(tx.hash) && same(tx.blockHash, block.hash) && integer(tx.transactionIndex) === position);

export function createChainScan({ chain, chainId, now = Date.now, keptReceipts = 4000, historyBlocks = 50, historyAtOnce = 6 }) {
  // The receipts of a block never change: those a provider gave for a page are kept, by block hash.
  // Our own node answers in milliseconds, and a long search would only push useful blocks out.
  const kept = new Map();
  let held = 0;
  const keep = (block, receipts) => {
    if (kept.has(block.hash)) return;
    kept.set(block.hash, receipts); held += receipts.size;
    for (const [oldest, value] of kept) { if (held <= keptReceipts) break; kept.delete(oldest); held -= value.size; }
  };
  // All receipts of exactly this block, or nothing. Every Ink block holds at least its system
  // transaction, so an empty list is a missing one. Blooms and unused fields are not worth keeping.
  const receiptsOf = (block, answer) => {
    if (!Array.isArray(answer) || !answer.length || answer.length !== block.transactions.length) return null;
    const byHash = new Map(answer.map(receipt => [String(receipt?.transactionHash).toLowerCase(), receipt]));
    if (!block.transactions.every(tx => { const receipt = byHash.get(tx.hash.toLowerCase()); return receipt && same(receipt.blockHash, block.hash); })) return null;
    for (const receipt of answer) delete receipt.logsBloom;
    return byHash;
  };

  async function bodies(from, count, signal) {
    const heights = Array.from({ length: Math.min(count, from + 1) }, (_, index) => from - index);
    const blocks = await chain.batch(heights.map(height => ["eth_getBlockByNumber", [toHex(height), true]]), signal);
    if (blocks.some((block, index) => !wholeBlock(block, heights[index]) || index > 0 && !same(blocks[index - 1].parentHash, block.hash))) return null;
    return blocks;
  }

  /**
   * A map from block hash to its receipts by transaction hash. `archive(heights)` reads many old blocks
   * in few requests; without it, single history calls serve a page, at most `historyBlocks` of them.
   */
  async function receipts(blocks, { signal, archive } = {}) {
    const found = new Map(), missing = blocks.filter(block => { const known = kept.get(block.hash); if (known) found.set(block.hash, known); return !known; });
    const accept = (block, answer) => { const value = receiptsOf(block, answer); if (value) found.set(block.hash, value); return Boolean(value); };
    if (!missing.length) return found;
    const answers = await chain.batch(missing.map(block => ["eth_getBlockReceipts", [block.number]]), signal);
    const old = missing.filter((block, index) => !accept(block, answers[index]));
    if (!old.length) return found;
    if (archive) {
      const values = await archive(old.map(block => integer(block.number))).catch(() => []);
      old.forEach((block, index) => accept(block, values[index]));
      return found;
    }
    const queue = old.slice(0, historyBlocks);
    await Promise.all(Array.from({ length: Math.min(historyAtOnce, queue.length) }, async () => {
      // One refusal ends the reading: rows without a result say so, and the page does not wait.
      for (let block; (block = queue.shift());) if (!await chain.history("eth_getBlockReceipts", [block.number], signal).then(value => accept(block, value), () => false)) queue.length = 0; else keep(block, found.get(block.hash));
    }));
    return found;
  }

  /**
   * One page, newest first: { items: [{ block, tx, receipt }], next: { block_number, transaction_index } | null, head }.
   * @param {object} options
   * @param {{block_number:number, transaction_index:number}|null} [options.before]  rows strictly before this position
   * @param {number} [options.first] newest block to read     @param {number} [options.last] oldest block to read
   * @param {(tx, block) => boolean|Promise<boolean>} [options.test]  chosen from the body alone
   * @param {(receipt) => boolean} [options.settle]  chosen from the result: every candidate's receipt is then needed
   * @param {string[]} [options.topics]  every row of interest emits one of these events: while our node keeps
   *   the event logs, stretches without any are passed over in one read
   * @param {number} [options.maxBlocks]  a rare result stops here with a position to go on from; with an
   *   empty page it goes further, until `softDeadline`, which ends every search
   */
  return { receipts, bodies, async page({ head, before = null, first = Infinity, last = 0, limit = 50, test, settle, topics, archive, maxBlocks = 1500, archiveBlocks = 600, softDeadline = Infinity, signal }) {
    const chosen = [];
    let height = Math.min(head.number, first, before ? before.block_number : Infinity), walked = 0, archived = 0, child = null, seen = 0;
    const page = async next => {
      if (!settle && chosen.length) {
        const blocks = [...new Map(chosen.map(item => [item.block.hash, item.block])).values()];
        const found = await receipts(blocks, { signal, archive }).catch(() => new Map());
        for (const item of chosen) item.receipt = found.get(item.block.hash)?.get(item.tx.hash.toLowerCase()) ?? null;
      }
      return { items: chosen, next, head };
    };
    let tries = 0, stride = 10, stretch = null;
    while (height >= last) {
      if (topics) {
        if (!stretch || height < stretch.from) {
          const from = Math.max(last, height - 499);
          const logs = await chain.local("eth_getLogs", [{ fromBlock: toHex(from), toBlock: toHex(height), topics: [topics] }], signal).catch(error => { if (signal?.aborted) throw error; return null; });
          stretch = Array.isArray(logs) ? { from, heights: new Set(logs.map(log => integer(log?.blockNumber))) } : null;
          // Beyond what the node keeps, every block is read, as without this help.
          if (!stretch) topics = null;
        }
        if (stretch) {
          let next = height;
          while (next >= stretch.from && !stretch.heights.has(next)) next--;
          if (next < height) { height = next; child = null; }
          if (height < stretch.from) {
            if (height >= last && now() >= softDeadline) return page({ block_number: height, transaction_index: BLOCK_TOP });
            continue;
          }
        }
      }
      const density = walked ? Math.max(seen / walked, 0.5) : 25, startedAt = now();
      const wanted = stretch ? 5 : test || settle ? stride : Math.min(stride, Math.ceil((limit - chosen.length) / density) + 1);
      const blocks = await bodies(height, Math.max(1, Math.min(wanted, height - last + 1)), signal).catch(error => { if (signal?.aborted) throw error; return null; });
      // Requests grow while the node answers quickly, and shrink when it is busy or fails.
      const tookMs = now() - startedAt;
      stride = !blocks || tookMs > 1500 ? Math.max(1, stride >> 2) : tookMs < 400 ? Math.min(50, stride * 2) : stride;
      // Two blocks that do not follow each other: the chain changed during the read. Once more, then stop.
      if (!blocks || child && !same(child.parentHash, blocks[0].hash)) {
        if (chosen.length || ++tries > 2) { if (chosen.length) return page({ block_number: height, transaction_index: BLOCK_TOP }); throw new ChainUnavailableError(); }
        child = null; continue;
      }
      const candidates = await Promise.all(blocks.map(async block => {
        const end = before && integer(block.number) === before.block_number ? before.transaction_index : BLOCK_TOP;
        const rows = block.transactions.slice(0, end);
        if (!test) return rows;
        const answers = await Promise.all(rows.map(tx => test(tx, block)));
        return rows.filter((_, index) => answers[index]);
      }));
      const concerned = settle ? blocks.filter((_, index) => candidates[index].length) : [];
      const results = concerned.length ? await receipts(concerned, { signal, archive }).catch(error => { if (signal?.aborted) throw error; return new Map(); }) : null;
      for (const [index, block] of blocks.entries()) {
        const number = integer(block.number);
        if (settle && candidates[index].length && !results.has(block.hash)) {
          // The results of this block cannot be read now: say so, or give what is already certain.
          if (!walked) throw new ChainUnavailableError("oldResultsUnavailable");
          return page({ block_number: number, transaction_index: before?.block_number === number ? before.transaction_index : BLOCK_TOP });
        }
        for (const tx of candidates[index].toReversed()) {
          const receipt = results?.get(block.hash)?.get(tx.hash.toLowerCase()) ?? null;
          if (settle && !settle(receipt)) continue;
          chosen.push({ block, tx, receipt });
          if (chosen.length >= limit) {
            const position = integer(tx.transactionIndex);
            return page(position > 0 ? { block_number: number, transaction_index: position } : number > last ? { block_number: number - 1, transaction_index: BLOCK_TOP } : null);
          }
        }
        walked++; seen += block.transactions.length; height = number - 1; child = block;
      }
      archived += concerned.filter(block => head.number - integer(block.number) > 10000).length;
      const enough = now() >= softDeadline || walked >= maxBlocks && chosen.length > 0;
      if (height >= last && (enough || archived >= archiveBlocks)) return page({ block_number: height, transaction_index: BLOCK_TOP });
    }
    return page(null);
  } };
}
