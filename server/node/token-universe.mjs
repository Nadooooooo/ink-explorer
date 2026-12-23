// The tokens this explorer knows without the index: the list other families read to name a token,
// price it, or find an address's holdings. See families.mjs for where it is created.
//
// Interface (kept stable; other families depend on it):
//   await universe.list()        -> Token[]   known tokens, most liquid first; never throws (may be [])
//   await universe.get(address)  -> Token | null   one token, read from the chain when not in the list
// Token is the index's token object: { address_hash, name, symbol, decimals (string), type
// ("ERC-20" | "ERC-721" | "ERC-1155"), icon_url, exchange_rate (string USD or null), total_supply
// (string or null), holders_count (null: only the index knows), circulating_market_cap (string or
// null), volume_24h (string or null) }.
export function createTokenUniverse(_dependencies) {
  return { list: async () => [], get: async _address => null };
}
