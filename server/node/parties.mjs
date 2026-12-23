// Who an address is, without the index: the contracts the OP stack places at fixed addresses, the
// tokens this explorer knows, the labels its community approved, and the node's word on whether it
// holds code. What only the index knows (verified source, proxy target, ENS) is null.
import { checksum } from "../canonical-feed.mjs";

const ADDRESS = /^0x[\da-f]{40}$/i;
// specs.optimism.io/protocol/predeploys.html, and the ERC-4337 entry points.
const SYSTEM_CONTRACTS = new Map(Object.entries({
  "0x4200000000000000000000000000000000000006": "WETH9",
  "0x4200000000000000000000000000000000000007": "L2CrossDomainMessenger",
  "0x420000000000000000000000000000000000000f": "GasPriceOracle",
  "0x4200000000000000000000000000000000000010": "L2StandardBridge",
  "0x4200000000000000000000000000000000000011": "SequencerFeeVault",
  "0x4200000000000000000000000000000000000012": "OptimismMintableERC20Factory",
  "0x4200000000000000000000000000000000000014": "L2ERC721Bridge",
  "0x4200000000000000000000000000000000000015": "L1Block",
  "0x4200000000000000000000000000000000000016": "L2ToL1MessagePasser",
  "0x4200000000000000000000000000000000000017": "OptimismMintableERC721Factory",
  "0x4200000000000000000000000000000000000018": "ProxyAdmin",
  "0x4200000000000000000000000000000000000019": "BaseFeeVault",
  "0x420000000000000000000000000000000000001a": "L1FeeVault",
  "0x420000000000000000000000000000000000001b": "OperatorFeeVault",
  "0x4200000000000000000000000000000000000020": "SchemaRegistry",
  "0x4200000000000000000000000000000000000021": "EAS",
  "0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789": "EntryPoint",
  "0x0000000071727de22e5e9d8baf0edac6f37da032": "EntryPoint",
  "0x4337084d9e255ff0702461cf8895ce9e3b5ff108": "EntryPoint",
}));

/** The index's address object, with null for all that is not known. */
export const party = (hash, known = {}) => ({
  ens_domain_name: null, hash: checksum(hash), implementations: null, is_contract: null, is_scam: null, is_verified: null,
  metadata: null, name: null, private_tags: [], proxy_type: null, public_tags: [], reputation: null, watchlist_names: [], ...known,
});

/** The calls are bounded: one batch for the code of all unknown addresses, and lists already in memory. */
export function createPartyBook({ chain, tokens, communityTags, now = Date.now, keptMs = 600000, limit = 10000, patienceMs = 1500 }) {
  const code = new Map();
  let listed = { source: null, byAddress: new Map() };

  // The list may still be loading on the first visit: a page does not wait for names.
  async function knownTokens() {
    let timer;
    const list = await Promise.race([Promise.resolve().then(() => tokens.list()).catch(() => null), new Promise(resolve => { timer = setTimeout(resolve, patienceMs, null); })]);
    clearTimeout(timer);
    if (Array.isArray(list) && list !== listed.source) listed = { source: list, byAddress: new Map(list.filter(token => ADDRESS.test(token?.address_hash || "")).map(token => [token.address_hash.toLowerCase(), token])) };
    return listed.byAddress;
  }

  async function learnCode(addresses, signal) {
    const unknown = addresses.filter(address => !(code.get(address)?.until > now()));
    for (let index = 0; index < unknown.length; index += 50) {
      const part = unknown.slice(index, index + 50);
      const answers = await chain.batch(part.map(address => ["eth_getCode", [address, "latest"]]), signal).catch(() => []);
      part.forEach((address, position) => {
        const answer = answers[position];
        if (typeof answer !== "string" || !/^0x(?:[\da-f]{2})*$/i.test(answer)) return;
        code.delete(address);
        code.set(address, { value: answer.length > 2, until: now() + keptMs });
        if (code.size > limit) code.delete(code.keys().next().value);
      });
    }
  }

  /** A map from lowercase address to its address object. Unknown facts stay null; this never throws. */
  async function describe(addresses, signal) {
    const wanted = [...new Set(addresses.filter(address => ADDRESS.test(address || "")).map(address => address.toLowerCase()))];
    const [byAddress] = await Promise.all([knownTokens(), learnCode(wanted, signal)]);
    const entries = await Promise.all(wanted.map(async address => {
      const token = byAddress.get(address), base = party(address, { is_contract: code.get(address)?.value ?? null, name: token?.name || token?.symbol || SYSTEM_CONTRACTS.get(address) || null });
      return [address, await Promise.resolve().then(() => communityTags.enrich(base)).catch(() => base)];
    }));
    return new Map(entries);
  }
  return { describe, knownTokens };
}
