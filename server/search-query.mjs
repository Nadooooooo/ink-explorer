import { readFile } from "node:fs/promises";
import path from "node:path";
import { getAddress } from "ethers";
import { isAddress, isHash, isoTime, toHex } from "./chain-values.mjs";
import { PAGE_SIZE } from "./node/query.mjs";
import { fromOtherService, ServiceUnavailableError } from "./public-failure.mjs";

const flatKeys = new Set([
  "q", "next_page_params_type", "address_hash", "block_hash", "holders_count",
  "inserted_at", "item_type", "items_count", "name", "transaction_hash",
]);
const cursorKeys = new Set([
  "label[name]", "label[inserted_at]",
  "contract[certified]", "contract[name]", "contract[inserted_at]",
  "token[circulating_market_cap]", "token[fiat_value]", "token[is_verified_via_admin_panel]",
  "token[holder_count]", "token[name]", "token[inserted_at]",
  "metadata_tag[address_hash]", "metadata_tag[metadata_next_page_params]",
  "metadata_tag[metadata_next_page_params][page_token]", "metadata_tag[metadata_next_page_params][page_size]",
  "metadata_tag[end_of_tags]", "metadata_tag[addresses_index]", "tac_operation[page_token]",
]);

// Cursor keys are from Blockscout's search pagination contract. Keep the fixed
// upstream route and reject unrelated parameters instead of opening a proxy.
export function searchQuery(searchParams) {
  const result = new URLSearchParams();
  for (const [key, value] of searchParams) {
    if ((!flatKeys.has(key) && !cursorKeys.has(key)) || result.has(key)) return null;
    result.set(key, key === "q" ? value.trim().slice(0, 140) : value);
  }
  if (!result.has("q")) result.set("q", "");
  return result;
}

const HEIGHT = /^\d{1,15}$/;
const DOMAIN = /^(?=.{3,250}$)[^\s.:/\\?#%]+(?:\.[^\s.:/\\?#%]+)+$/u;
const NAMES = "https://bens.services.blockscout.com/api/v1/domains:lookup";

const height = value => typeof value === "string" && /^0x[\da-f]{1,13}$/i.test(value) ? Number.parseInt(value, 16) : null;
const time = block => { const seconds = height(block?.timestamp); return seconds === null ? null : isoTime(seconds); };
const blockItem = block => ({ type: "block", block_hash: block.hash, block_number: height(block.number), block_type: "block", timestamp: time(block), priority: 3, url: `/block/${block.hash}`, _ink_source: "node" });
const tokenItem = token => ({
  type: "token", address_hash: token.address_hash, name: token.name ?? null, symbol: token.symbol ?? null, token_type: token.type ?? null, icon_url: token.icon_url ?? null,
  exchange_rate: token.exchange_rate ?? null, circulating_market_cap: token.circulating_market_cap ?? null, total_supply: token.total_supply ?? null,
  address_url: `/address/${token.address_hash}`, token_url: `/token/${token.address_hash}`, is_smart_contract_address: true, is_smart_contract_verified: null,
  is_verified_via_admin_panel: null, certified: null, reputation: null, priority: 2, _ink_source: "node",
});
const identity = item => [item?.type, item?.address_hash || item?.transaction_hash || item?.block_hash || item?.user_operation_hash || "", item?.type === "metadata_tag" ? item.metadata?.slug : item?.ens_info?.name || ""].join(":").toLowerCase();

// Letters as a visitor types them: USD₮0 is found by "usdt0", an accent or a full-width letter by its plain one.
const LOOKALIKES = { "₮": "t", "₿": "b" };
const plain = value => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[₮₿]/g, letter => LOOKALIKES[letter]).toLowerCase() || value;

// The best answer first: the exact symbol or name, then the start of one, then any part of it.
// Within a rank the order of the universe (most liquid first) is kept.
function rankTokens(tokens, query) {
  const wanted = plain(query), ranks = [[], [], []];
  for (const token of tokens) {
    if (!isAddress(token?.address_hash)) continue;
    const words = [token.symbol, token.name].filter(value => typeof value === "string").map(plain);
    const rank = words.includes(wanted) ? 0 : words.some(value => value.startsWith(wanted)) ? 1 : words.some(value => value.includes(wanted)) ? 2 : -1;
    if (rank >= 0) ranks[rank].push(token);
  }
  return ranks.flat();
}

/**
 * Search without the index: what can be answered exactly. An address, a transaction, a block come from
 * our node; a token from the known tokens; a public label from this explorer's approved ones; a domain
 * from the names service. An index that is open completes these on names, which only it knows in full.
 * `_ink_scope: "known"` tells the page that a name was only looked for among what is known here.
 */
export function createSearch({ chain, chainId, cached, fetchJson, indexSource, explorerApi, tokens, communityTags, sourcify, dataDir, readText = file => readFile(file, "utf8") }) {
  // The store reads the labels of one address; a search by label needs them all.
  const labels = () => cached("search-labels", 30000, async () => {
    let approved;
    try { approved = JSON.parse(await readText(path.join(dataDir, "community-tags", String(chainId), "approved.json"))); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    return Object.entries(approved).flatMap(([address, tags]) => isAddress(address) && Array.isArray(tags) ? tags.filter(tag => typeof tag?.name === "string").map(tag => ({ address, tag })) : []);
  });

  async function byAddress(address, signal) {
    const [token, code, profile, source] = await Promise.allSettled([
      tokens.get(address), chain.local("eth_getCode", [address, "latest"], signal), communityTags.enrich({ hash: address }), sourcify.summary(address, signal),
    ]);
    const known = token.status === "fulfilled" ? token.value : null;
    const isContract = code.status === "fulfilled" && typeof code.value === "string" ? code.value !== "0x" : null;
    const verified = source.status === "fulfilled" ? source.value : null;
    const tag = profile.status === "fulfilled" ? profile.value.metadata?.tags?.[0]?.name : null;
    const hash = getAddress(address.toLowerCase());
    return [...known ? [{ ...tokenItem(known), is_smart_contract_verified: verified ? true : null }] : [], {
      type: "address", address_hash: hash, name: tag || known?.name || verified?.name || null, ens_info: null, is_smart_contract_address: isContract,
      // Unknown to Sourcify is not "unverified": the index may know the source.
      is_smart_contract_verified: isContract === false ? false : verified ? true : null, certified: null, reputation: null, priority: 0, url: `/address/${hash}`, _ink_source: "node",
    }];
  }

  async function byHash(hash, signal) {
    const [transaction, block] = await chain.batch([["eth_getTransactionByHash", [hash]], ["eth_getBlockByHash", [hash, false]]], signal);
    if (block?.hash?.toLowerCase() === hash.toLowerCase()) return [blockItem(block)];
    if (transaction?.hash?.toLowerCase() === hash.toLowerCase()) {
      const parent = transaction.blockNumber ? await chain.local("eth_getBlockByNumber", [transaction.blockNumber, false], signal).catch(() => null) : null;
      return [{ type: "transaction", transaction_hash: transaction.hash, timestamp: time(parent), priority: 0, url: `/tx/${transaction.hash}`, _ink_source: "node" }];
    }
    const failed = [transaction, block].find(value => value instanceof Error);
    if (failed) throw failed;
    return [];
  }

  async function byHeight(value, signal) {
    const block = await chain.local("eth_getBlockByNumber", [toHex(BigInt(value)), false], signal);
    return isHash(block?.hash) ? [blockItem(block)] : [];
  }

  const byLabel = async query => (await labels()).filter(({ tag }) => plain(tag.name).includes(plain(query)))
    .map(({ address, tag }) => ({ type: "metadata_tag", address_hash: getAddress(address.toLowerCase()), name: tag.name, metadata: { name: tag.name, slug: tag.slug ?? null, tagType: tag.tagType ?? null, ordinal: tag.ordinal ?? null, meta: tag.meta ?? {} },
      ens_info: null, is_smart_contract_address: null, is_smart_contract_verified: null, certified: null, reputation: null, priority: 0, url: `/address/${address}`, _ink_source: "node" }));

  async function byDomain(name) {
    const found = await cached(`search-domain:${name.toLowerCase()}`, 60000, () => fromOtherService(() => fetchJson(`${NAMES}?${new URLSearchParams({ name, only_active: "true", protocols: "ens" })}`)));
    if (!Array.isArray(found?.items)) throw new ServiceUnavailableError();
    return found.items.filter(item => typeof item?.name === "string" && item.name).slice(0, 10).map(item => {
      const address = isAddress(item.resolved_address?.hash) ? getAddress(item.resolved_address.hash.toLowerCase()) : null;
      return { type: "ens_domain", address_hash: address, name: null, ens_info: { address_hash: address, name: item.name, expiry_date: item.expiry_date ?? null, names_count: null, protocol: item.protocol ? { id: item.protocol.id, short_name: item.protocol.short_name } : null },
        is_smart_contract_address: null, is_smart_contract_verified: null, certified: null, reputation: null, priority: 0, url: address ? `/address/${address}` : null };
    });
  }

  /** `query` is the answer of searchQuery(). */
  return async function search(query, signal) {
    const value = query.get("q"), url = `${explorerApi}/search?${query}`;
    const offset = query.get("next_page_params_type") === "known" ? Number(query.get("items_count")) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) return { items: [], next_page_params: null };
    // The next page of an answer of the index is the index's own.
    if (!offset && [...query.keys()].some(key => key !== "q")) return fromOtherService(() => fetchJson(url));

    if (isHash(value)) {
      const items = await byHash(value, signal).catch(error => error);
      // Only the index knows user operations. Anything our node found is complete.
      if (Array.isArray(items) && items.length || !indexSource.usable(url)) { if (items instanceof Error) throw items; return { items, next_page_params: null }; }
      return fromOtherService(() => fetchJson(url)).catch(error => { if (Array.isArray(items)) return { items, next_page_params: null }; throw error; });
    }

    const address = isAddress(value);
    const found = await Promise.allSettled(address ? [byAddress(value, signal)] : [
      ...HEIGHT.test(value) ? [byHeight(value, signal)] : [],
      ...DOMAIN.test(value) ? [byDomain(value)] : [],
      tokens.list().then(list => rankTokens(list, value).map(tokenItem)),
      byLabel(value),
    ]);
    const known = found.flatMap(result => result.status === "fulfilled" ? result.value : []);
    // An address is answered by the node: the index only adds a name, not worth its last credits.
    const indexed = !offset && indexSource.usable(url, { optional: address }) ? await fetchJson(url, 6000, true, false, false, address).catch(() => null) : null;
    if (Array.isArray(indexed?.items)) {
      const seen = new Set(indexed.items.map(identity));
      return { ...indexed, items: [...known.filter(item => !seen.has(identity(item))), ...indexed.items] };
    }
    const failed = found.find(result => result.status === "rejected");
    // Nothing found while a source did not answer is not "no result".
    if (!known.length && failed) throw failed.reason;
    const more = known.length > offset + PAGE_SIZE;
    return { items: known.slice(offset, offset + PAGE_SIZE), next_page_params: more ? { next_page_params_type: "known", items_count: offset + PAGE_SIZE } : null, ...address ? {} : { _ink_scope: "known" } };
  };
}
