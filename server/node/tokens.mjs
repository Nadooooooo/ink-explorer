// Tokens answered from the chain itself. See families.mjs for the contract.
//
// Who answers each path, from a comparison with the index (Sepolia live and the rescued mainnet
// answers, 2026-12-23). "Open" means the index may be asked now for something our node also knows.
//
//   tokens                     without a key an open index answers: it is free and also gives holders.
//                              With a key the plain list is ours: the page asks again every minute (30
//                              credits a call) and the names, supplies and order by market cap are the
//                              same. Searches, NFT filters and the order by holders still go to an open
//                              index, which knows every token ever created.
//   tokens/<a>, /counters      open index first: only it counts holders and transfers.
//   tokens/<a>/transfers       without a key, open index first (method names, full history). With a key
//                              ours while the recent logs fill a page: same rows, 30 credits saved for
//                              each reader; the cursor is the index's own, which continues further back.
//   tokens/<a>/holders         index only: no contract lists its holders.
//   tokens/<a>/instances       open index first; ours only for a collection that enumerates itself.
//   .../instances/<id>         without a key, open index first. With a key ours: owner and metadata are
//                              the contract's own statements, and fresher.
//   .../instances/<id>/transfers and /transfers-count   open index first (whole history).
//
// The family is "node-first" so that it is asked every time; it declines whatever belongs to an open
// index, and is asked again, with the error, when the index then fails.
import { getAddress } from "ethers";
import { UpstreamHttpError } from "../block-indexing.mjs";
import { isoTime } from "../chain-values.mjs";
import { LOG_WINDOW } from "./event-logs.mjs";
import { TRANSFER, TRANSFER_BATCH, TRANSFER_SINGLE } from "./token-universe.mjs";

const PAGE = 50, FIRST_SPAN = 200, MAX_BATCH_IDS = 1000;
const PATH = /^tokens(?:\/(0x[\da-f]{40})(?:\/(transfers|holders|counters|instances)(?:\/([\w.-]{1,160})(?:\/(transfers|transfers-count))?)?)?)?$/i;
const ZERO = `0x${"0".repeat(40)}`, DEAD = `0x${"0".repeat(36)}dead`;
const SORTS = { circulating_market_cap: "circulating_market_cap", fiat_value: "exchange_rate", volume_24h: "volume_24h" };
const word = value => BigInt(value).toString(16).padStart(64, "0");
const hex = value => `0x${value.toString(16)}`;
const integer = data => typeof data === "string" && /^0x[\da-f]{64}$/i.test(data) ? BigInt(data) : null;
const addressAt = data => typeof data === "string" && /^0x0{24}[\da-f]{40}$/i.test(data) ? getAddress(`0x${data.slice(-40)}`) : null;
const reverted = error => error?.code === 3 || /revert|invalid opcode|out of gas|stack underflow/i.test(error?.message || "");
const whole = value => /^\d{1,15}$/.test(value ?? "") ? Number(value) : null;

/** The token object with every field of the index; what only the index knows stays null. */
const indexed = token => ({ ...token, circulating_supply: null, reputation: null, ui_multiplier: null, new_ui_multiplier: null, ui_multiplier_effective_at: null, _ink_source: "node" });

/** Filters, order and page of the known tokens, as the index does them. */
export function selectTokens(tokens, params) {
  const query = (params.get("q") || "").trim().toLowerCase().slice(0, 256);
  const types = (params.get("type") || "").split(",").map(type => type.trim()).filter(Boolean);
  const asked = params.get("sort") || "circulating_market_cap", sort = Object.hasOwn(SORTS, asked) ? asked : "circulating_market_cap";
  const direction = params.get("order") === "asc" ? 1 : -1, field = SORTS[sort];
  // Values nobody states come last in both directions, in the list's own order (most liquid, then most active).
  const ranked = tokens.map((token, place) => ({ token, place, value: token[field] === null ? null : Number(token[field]) }))
    .filter(({ token }) => (!types.length || types.includes(token.type)) &&
      (!query || token.address_hash.toLowerCase() === query || [token.name, token.symbol].some(text => text?.toLowerCase().includes(query))))
    .sort((a, b) => a.value === null || b.value === null ? Number(a.value === null) - Number(b.value === null) || a.place - b.place : direction * (a.value - b.value) || a.place - b.place)
    .map(({ token }) => token);
  // The page before ended at this token. Prices move between two pages: its place then tells where to go on.
  const last = params.get("contract_address_hash")?.toLowerCase(), found = last ? ranked.findIndex(token => token.address_hash.toLowerCase() === last) : -1;
  const start = found >= 0 ? found + 1 : whole(params.get("items_count")) ?? 0;
  const items = ranked.slice(start, start + PAGE), end = start + items.length;
  return { sort, items, next_page_params: end < ranked.length && items.length
    ? { contract_address_hash: items.at(-1).address_hash.toLowerCase(), items_count: end, source: "node" } : null };
}

/** One log read into the rows the index makes of it, newest item last. Malformed logs give nothing. */
export function transferRows(log) {
  const topics = Array.isArray(log?.topics) ? log.topics : [], data = typeof log?.data === "string" && /^0x(?:[\da-f]{64})*$/i.test(log.data) ? log.data.slice(2) : null;
  const block = Number(log?.blockNumber), index = Number(log?.logIndex), time = Number(log?.blockTimestamp);
  if (data === null || log.removed || !Number.isSafeInteger(block) || !Number.isSafeInteger(index) || !/^0x[\da-f]{64}$/i.test(log.transactionHash || "")) return [];
  const at = place => BigInt(`0x${data.slice(place * 64, place * 64 + 64)}`), words = data.length / 64;
  const row = (from, to, amount) => from && to ? [{ from, to, block, index, transaction: log.transactionHash, blockHash: log.blockHash, time: Number.isSafeInteger(time) && time > 0 ? time : null, ...amount }] : [];
  const signature = String(topics[0]).toLowerCase();
  if (signature === TRANSFER && topics.length === 3 && words === 1) return row(addressAt(topics[1]), addressAt(topics[2]), { value: String(at(0)) });
  if (signature === TRANSFER && topics.length === 4 && integer(topics[3]) !== null) return row(addressAt(topics[1]), addressAt(topics[2]), { id: String(BigInt(topics[3])) });
  if (topics.length !== 4) return [];
  if (signature === TRANSFER_SINGLE && words === 2) return row(addressAt(topics[2]), addressAt(topics[3]), { id: String(at(0)), value: String(at(1)) });
  if (signature !== TRANSFER_BATCH || words < 4) return [];
  // Two arrays of the same length: token ids, then amounts.
  const list = offset => {
    if (offset % 32n || offset / 32n >= BigInt(words)) return null;
    const start = Number(offset / 32n), length = at(start);
    if (length > BigInt(MAX_BATCH_IDS) || start + 1 + Number(length) > words) return null;
    return Array.from({ length: Number(length) }, (_, place) => at(start + 1 + place));
  };
  const ids = list(at(0)), values = list(at(1));
  if (!ids || !values || ids.length !== values.length) return [];
  return ids.flatMap((id, place) => row(addressAt(topics[2]), addressAt(topics[3]), { id: String(id), value: String(values[place]), place }));
}

export function createTokensFamily({ chain, tokens, cached, readNftMetadata, indexSource, explorerApi, metadataMs = 8000 }) {
  const code = new Map(), enumerable = new Map();
  const remember = (map, key, value) => { map.delete(key); map.set(key, value); if (map.size > 5000) map.delete(map.keys().next().value); };
  const keyed = () => indexSource.status().mode === "keyed";
  const notFound = () => new UpstreamHttpError(404);

  /** Address objects of the index. Names, tags and verification are the index's: null here, never guessed. */
  async function entities(addresses, signal) {
    const hashes = [...new Set(addresses)], unknown = hashes.filter(hash => !code.has(hash) && hash !== ZERO);
    const answers = await chain.batch(unknown.map(hash => ["eth_getCode", [hash, "latest"]]), signal).catch(() => []);
    unknown.forEach((hash, place) => { if (typeof answers[place] === "string") remember(code, hash, answers[place].length > 2); });
    return new Map(hashes.map(hash => [hash, { hash, name: null, ens_domain_name: null, is_contract: hash === ZERO ? false : code.get(hash) ?? null, is_verified: null, is_scam: null,
      implementations: [], proxy_type: null, metadata: null, private_tags: [], public_tags: [], watchlist_names: [], reputation: null }]));
  }

  /** Newest transfers of a contract (of one token id when `id` is given) in the blocks our node keeps. */
  async function transfers(address, token, params, signal, id = null) {
    const before = { block: whole(params.get("block_number")), index: whole(params.get("index")), place: whole(params.get("index_in_batch")) };
    if (params.has("block_number") && (before.block === null || before.index === null)) throw new UpstreamHttpError(422);
    const head = Number(await chain.local("eth_blockNumber", [], signal));
    let floor = Math.max(0, head - LOG_WINDOW + 1), to = before.block === null ? head : Math.min(head, before.block), span = FIRST_SPAN;
    const older = row => before.block === null || row.block < before.block || row.block === before.block &&
      (row.index < before.index || row.index === before.index && before.place !== null && (row.place ?? 0) < before.place);
    // An ERC-721 id is indexed in the log; an ERC-1155 id is not, so its rows are filtered here.
    const topics = id === null ? [[TRANSFER, TRANSFER_SINGLE, TRANSFER_BATCH]] : token.type === "ERC-1155" ? [[TRANSFER_SINGLE, TRANSFER_BATCH]] : [TRANSFER, null, null, `0x${word(id)}`];
    if (id !== null) span = LOG_WINDOW;   // one token moves rarely: read the window at once
    const rows = [];
    while (to >= floor && rows.length <= PAGE) {
      const from = Math.max(floor, to - span + 1);
      let logs;
      try { logs = await chain.local("eth_getLogs", [{ address, topics, fromBlock: hex(from), toBlock: hex(to) }], signal); }
      catch (error) {
        if (signal?.aborted) throw error;
        // Pruned a little earlier than expected, or too many logs for one answer: read a shorter range.
        if (span <= 25 && !chain.pruned(error)) throw error;
        if (span <= 25) { floor = to + 1; break; }
        span = Math.max(25, Math.floor(span / 4)); continue;
      }
      if (!Array.isArray(logs)) throw new Error("Malformed logs");
      const found = logs.flatMap(transferRows).filter(row => older(row) && (id === null || row.id === id));
      rows.push(...found.sort((a, b) => b.block - a.block || b.index - a.index || (b.place ?? 0) - (a.place ?? 0)));
      to = from - 1; span *= 5;
    }
    const page = rows.slice(0, PAGE), more = rows.length > PAGE, last = page.at(-1);
    const [people, oldest] = await Promise.all([entities(page.flatMap(row => [row.from, row.to]), signal),
      chain.local("eth_getBlockByNumber", [hex(Math.min(floor, head)), false], signal).catch(() => null)]);
    const owner = indexed(token), started = Number(oldest?.timestamp);
    return { more,
      items: page.map(row => ({ block_hash: row.blockHash ?? null, block_number: row.block, log_index: row.index, transaction_hash: row.transaction,
        timestamp: row.time === null ? null : isoTime(row.time), method: null,
        type: row.from === ZERO ? "token_minting" : row.to === ZERO ? "token_burning" : "token_transfer",
        from: people.get(row.from), to: people.get(row.to), token: owner, token_type: token.type,
        total: row.id === undefined ? { decimals: token.decimals, value: row.value, ui_multiplier: null }
          : { token_id: row.id, token_instance: null, ...(row.value === undefined ? {} : { value: row.value, decimals: null }) },
        _ink_source: "node" })),
      next_page_params: more ? { block_number: last.block, index: last.index, ...(last.place === undefined ? {} : { index_in_batch: last.place }) } : null,
      _ink_source: "node",
      _ink_window: { from_block: floor, to_block: head, blocks: head - floor + 1, from_timestamp: started > 0 ? isoTime(started) : null } };
  }

  async function instance(token, id, signal) {
    let owner = null;
    if (token.type === "ERC-721") {
      try { owner = addressAt(await chain.local("eth_call", [{ to: token.address_hash, data: `0x6352211e${word(id)}` }, "latest"], signal)); }
      catch (error) { if (reverted(error)) throw notFound(); throw error; }
      if (!owner || owner === ZERO) throw notFound();
    }
    // The metadata is on a host the collection chose. It may be slow or gone: the owner is shown anyway.
    let timer;
    const media = await Promise.race([readNftMetadata(token.address_hash, id, token.type).catch(() => null), new Promise(resolve => { timer = setTimeout(resolve, metadataMs, null); })]);
    clearTimeout(timer);
    const link = media?.metadata?.external_url ?? media?.metadata?.external_link;
    return { ...row(id, token), owner: owner && (await entities([owner], signal)).get(owner), token: indexed(token), metadata: media?.metadata ?? null,
      image_url: media?.image_url ?? null, animation_url: media?.animation_url ?? null, media_url: media?.animation_url ?? media?.image_url ?? null,
      external_app_url: typeof link === "string" && /^https?:\/\//i.test(link) ? link : null, _ink_source: "node" };
  }
  const row = (id, token) => ({ id, is_unique: token.type === "ERC-721" ? true : null, owner: null, metadata: null, image_url: null, animation_url: null, media_url: null,
    external_app_url: null, image_media_type: null, animation_media_type: null, media_type: null, thumbnails: null });

  /** Whether a collection lists its own tokens (ERC-721 Enumerable). Kept, since a contract does not change its mind. */
  async function enumerates(token, signal) {
    const to = token.address_hash;
    if (token.type !== "ERC-721") return false;
    if (!enumerable.has(to)) remember(enumerable, to, integer(await chain.local("eth_call", [{ to, data: `0x01ffc9a7${"780e9d63".padEnd(64, "0")}` }, "latest"], signal).catch(error => { if (reverted(error)) return null; throw error; })) === 1n);
    return enumerable.get(to) && /^\d{1,15}$/.test(token.total_supply ?? "");
  }
  /** One page of such a collection, newest first. */
  async function instances(token, params, signal) {
    if (params.has("unique_token") || !await enumerates(token, signal)) return undefined;
    const to = token.address_hash;
    const total = Number(token.total_supply), start = params.has("token_index") ? whole(params.get("token_index")) : total;
    if (start === null) throw new UpstreamHttpError(422);
    const end = Math.min(start, total), first = Math.max(0, end - PAGE);
    const places = Array.from({ length: end - first }, (_, offset) => end - 1 - offset);
    const ids = (await chain.batch(places.map(place => ["eth_call", [{ to, data: `0x4f6ccce7${word(place)}` }, "latest"]]), signal)).map(integer);
    // A contract that claims to enumerate and does not gives no page rather than a partial one.
    if (ids.some(id => id === null)) return undefined;
    const unique = [...new Set(ids.map(String))];
    const owners = (await chain.batch(unique.map(id => ["eth_call", [{ to, data: `0x6352211e${word(id)}` }, "latest"]]), signal)).map(addressAt);
    const people = await entities(owners.filter(Boolean), signal);
    return { items: unique.map((id, place) => ({ ...row(id, token), owner: people.get(owners[place]) ?? null, _ink_source: "node" })),
      next_page_params: first > 0 ? { token_index: first } : null, _ink_source: "node" };
  }

  async function profile(token, signal) {
    let burned = [null, null];
    if (token.type === "ERC-20") burned = (await chain.batch([ZERO, DEAD].map(holder => ["eth_call", [{ to: token.address_hash, data: `0x70a08231${word(holder)}` }, "latest"]]), signal).catch(() => [])).map(integer);
    const known = burned.length === 2 && burned.every(value => value !== null), sum = known ? burned[0] + burned[1] : null, supply = token.total_supply === null ? null : BigInt(token.total_supply);
    // Tells the page whether the list of items needs the index. null: the contract did not answer.
    const listed = token.type === "ERC-20" ? {} : { _ink_enumerable: await enumerates(token, signal).catch(() => null) };
    return { ...indexed(token), ...listed, _ink_floor: tokens.floor, burned_supply: known ? String(sum) : null,
      burn_address_balances: known ? [{ address_hash: ZERO, value: String(burned[0]) }, { address_hash: getAddress(DEAD), value: String(burned[1]) }] : null,
      calculated_circulating_supply: known && supply !== null && supply >= sum ? String(supply - sum) : null };
  }

  /** Whether our node should answer although the index could. Only a key makes credits count. */
  function ours(path, params) {
    if (!keyed()) return false;
    if (!path.address) return !params.get("q")?.trim() && !/ERC-(?:721|1155|404)/.test(params.get("type") || "") && params.get("sort") !== "holders_count";
    return path.part === "transfers" || path.part === "instances" && path.id !== undefined && !path.leaf;
  }

  async function answer({ suffix, params, error, signal }) {
    const [, address, part, id, leaf] = PATH.exec(suffix), path = { address, part, id, leaf };
    if (part === "holders") return undefined;
    const open = !error && indexSource.usable(`${explorerApi}/${suffix}`, { optional: true });
    // Cursors of our own list, and an order the index does not have, mean nothing to the index.
    const own = !address && (params.get("source") === "node" || params.get("sort") === "volume_24h") || params.has("token_index") || params.has("index_in_batch");
    if (open && !own && !ours(path, params)) return undefined;
    try { return await read(path, params, signal, open); }
    catch (failure) { if (open && !own && !(failure instanceof UpstreamHttpError)) return undefined; throw failure; }
  }

  async function read({ address, part, id, leaf }, params, signal, open) {
    if (!address) {
      const { sort, items, next_page_params } = selectTokens(await tokens.list(), params), wanted = params.get("q")?.trim() ?? "";
      // An address names one token exactly, listed or not.
      if (!items.length && /^0x[\da-f]{40}$/i.test(wanted)) { const token = await tokens.get(wanted); if (token) items.push(...selectTokens([token], params).items); }
      return { items: items.map(indexed), next_page_params, _ink_source: "node", _ink_sort: sort, _ink_floor: tokens.floor,
        _ink_sorts: [...Object.keys(SORTS), ...(open ? ["holders_count"] : [])] };
    }
    if (id !== undefined && (!/^\d+$/.test(id) || BigInt(id) >= 2n ** 256n)) throw notFound();
    const token = await cached(`node:token:${address.toLowerCase()}`, 5000, () => tokens.current(address));
    if (!token) { if (open) return undefined; throw notFound(); }
    const number = id === undefined ? null : String(BigInt(id));
    if (!part) return profile(token, signal);
    if (part === "counters") return { transfers_count: null, token_holders_count: null, ui_multiplier_changes_count: null, _ink_source: "node" };
    if (leaf === "transfers-count") return { transfers_count: null, _ink_source: "node" };
    if (part === "transfers" || leaf === "transfers") {
      const page = await cached(`node:token-transfers:${address.toLowerCase()}:${number ?? ""}:${params}`, 5000, () => transfers(token.address_hash, token, params, signal, number));
      const { more, ...value } = page;
      if (!open) return value;
      // The index goes further back than our logs: it takes over where they end.
      if (!more) return undefined;
      const { _ink_window: _window, ...rest } = value;
      return rest;
    }
    return number === null ? instances(token, params, signal) : cached(`node:nft:${address.toLowerCase()}:${number}`, 15000, () => instance(token, number, signal));
  }

  return { name: "tokens", policy: "node-first", match: suffix => PATH.test(suffix), answer };
}
