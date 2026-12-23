// Verified contracts, from Sourcify and our node. See families.mjs for the contract.
//
// Which source answers, path by path ("node-first" lets this family speak first; what it declines
// goes to the index):
//   smart-contracts                      Sourcify first, whatever the index says: the list then has one
//                                        stated source in every state of the index and costs no credit.
//                                        Sourcify cannot search by name or language: those go to the index.
//   smart-contracts/<address>            Sourcify first (free, and verified code can be kept), then the
//                                        index when it is open, because each knows contracts the other does
//                                        not. When neither can say, the answer says "not on Sourcify" with
//                                        the bytecode of our node, never "not verified anywhere".
//   smart-contracts/verification/config  the index while verifications are sent to it, otherwise what
//                                        Sourcify needs (see source-verification.mjs).
import path from "node:path";
import { getAddress } from "ethers";
import { UpstreamHttpError } from "../block-indexing.mjs";
import { createSearch } from "../search-query.mjs";
import { verificationDestination } from "../source-verification.mjs";
import { createSourcify } from "../sourcify.mjs";

const LIST = "smart-contracts", CONFIG = "smart-contracts/verification/config";
const DETAIL = /^smart-contracts\/(0x[\da-f]{40})$/i;
const PAGE = 24;
const DAY = 24 * 60 * 60 * 1000;

// Where proxies keep the address of their code (EIP-1967, and OpenZeppelin's slot before it).
const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";
const BEACON_SLOT = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";
const OPENZEPPELIN_SLOT = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3";
const IMPLEMENTATION_CALL = "0x5c60da1b";
const MINIMAL_PROXY = /^0x363d3d373d3d3d363d73([\da-f]{40})5af43d82803e903d91602b57fd5bf3/i;
const DELEGATED_ACCOUNT = /^0xef0100([\da-f]{40})$/i;
const word = value => typeof value === "string" && /^0x0{24}[\da-f]{40}$/i.test(value) && !/^0x0+$/.test(value) ? getAddress(`0x${value.slice(26).toLowerCase()}`) : null;

/**
 * What our node states about contracts now: `{ code, balance, admin, proxyType, implementation }` in
 * the order asked. A value the node did not give is undefined; `code` is "0x" for an address without any.
 */
export async function readContracts(chain, addresses, signal) {
  const reads = address => [["eth_getCode", [address, "latest"]], ["eth_getBalance", [address, "latest"]],
    ...[IMPLEMENTATION_SLOT, ADMIN_SLOT, BEACON_SLOT, OPENZEPPELIN_SLOT].map(slot => ["eth_getStorageAt", [address, slot, "latest"]])];
  const answers = await chain.batch(addresses.flatMap(reads), signal);
  const facts = addresses.map((_, index) => {
    const [code, balance, implementation, admin, beacon, older] = answers.slice(index * 6, index * 6 + 6);
    const fact = { code: typeof code === "string" && /^0x[\da-f]*$/i.test(code) ? code : undefined,
      balance: typeof balance === "string" && /^0x[\da-f]+$/i.test(balance) ? String(BigInt(balance)) : undefined, admin: word(admin), proxyType: null, implementation: null };
    const fixed = MINIMAL_PROXY.exec(fact.code), delegated = DELEGATED_ACCOUNT.exec(fact.code);
    if (fixed) Object.assign(fact, { proxyType: "eip1167", implementation: getAddress(`0x${fixed[1].toLowerCase()}`) });
    else if (delegated) Object.assign(fact, { proxyType: "eip7702", implementation: getAddress(`0x${delegated[1].toLowerCase()}`) });
    else if (word(implementation)) Object.assign(fact, { proxyType: "eip1967", implementation: word(implementation) });
    else if (word(beacon)) Object.assign(fact, { proxyType: "eip1967_beacon", beacon: word(beacon) });
    else if (word(older)) Object.assign(fact, { proxyType: "eip1967_oz", implementation: word(older) });
    return fact;
  });
  const beacons = facts.filter(fact => fact.beacon);
  if (beacons.length) {
    const targets = await chain.batch(beacons.map(fact => ["eth_call", [{ to: fact.beacon, data: IMPLEMENTATION_CALL }, "latest"]]), signal).catch(() => []);
    beacons.forEach((fact, index) => { fact.implementation = word(targets[index]); });
  }
  return facts;
}

const compiler = version => version ? `v${version.replace(/^v/, "")}` : null;
// Solidity states its optimizer and is off without it; Vyper has its own option, on unless refused.
function optimization({ language, settings }) {
  if (!settings) return { enabled: null, runs: null };
  if (language === "Vyper") return { enabled: settings.optimize === undefined ? null : settings.optimize !== false && settings.optimize !== "none", runs: null };
  const enabled = settings.optimizer?.enabled === true;
  // 200 runs is what the Solidity compiler applies when the input names none.
  return { enabled, runs: enabled ? Number.isSafeInteger(settings.optimizer.runs) ? settings.optimizer.runs : 200 : null };
}

// The index names licenses with its own keys; another SPDX name is passed on as the source writes it.
const LICENSES = { "UNLICENSE": "unlicense", "MIT": "mit", "GPL-2.0": "gnu_gpl_v2", "GPL-3.0": "gnu_gpl_v3", "LGPL-2.1": "gnu_lgpl_v2_1", "LGPL-3.0": "gnu_lgpl_v3", "BSD-2-CLAUSE": "bsd_2_clause",
  "BSD-3-CLAUSE": "bsd_3_clause", "MPL-2.0": "mpl_2_0", "OSL-3.0": "osl_3_0", "APACHE-2.0": "apache_2_0", "AGPL-3.0": "gnu_agpl_v3", "BUSL-1.1": "bsl_1_1", "UNLICENSED": "none", "NONE": "none" };
function license(source) {
  const stated = /SPDX-License-Identifier:\s*([\w.+-]{1,60})/.exec(source)?.[1];
  if (!stated) return "none";
  return LICENSES[stated.toUpperCase().replace(/-(?:ONLY|OR-LATER)$/, "")] || stated;
}

const proxyFields = (fact, name) => ({ proxy_type: fact ? fact.proxyType : null, implementations: fact?.implementation ? [{ address_hash: fact.implementation, name: name ?? null }] : [] });

/** A Sourcify record in the shape of the index, with what our node states about the address now. */
export function verifiedContract(record, { chainId, address, fact, implementationName }) {
  const main = record.sources.find(source => record.qualifiedName?.startsWith(`${source.file}:`)) || record.sources[0];
  const { enabled, runs } = optimization(record), exact = record.match === "exact_match";
  return {
    ...proxyFields(fact, implementationName),
    name: record.name, language: record.language?.toLowerCase() ?? null, compiler_version: compiler(record.compilerVersion),
    compiler_settings: record.settings, evm_version: typeof record.settings?.evmVersion === "string" ? record.settings.evmVersion : null,
    optimization_enabled: enabled, optimization_runs: runs, license_type: license(main.content),
    file_path: main.file, source_code: main.content,
    additional_sources: record.sources.filter(source => source !== main).map(source => ({ file_path: source.file, source_code: source.content })),
    external_libraries: record.libraries.map(library => ({ name: library.name, address_hash: getAddress(library.address.toLowerCase()) })),
    abi: record.abi, constructor_args: record.constructorArguments, decoded_constructor_args: null,
    creation_bytecode: record.creationBytecode, deployed_bytecode: fact?.code ?? null,
    creation_status: fact?.code && fact.code !== "0x" ? "success" : null, verified_at: record.verifiedAt,
    is_verified: true, is_fully_verified: exact, is_partially_verified: !exact,
    is_verified_via_sourcify: true, is_verified_via_eth_bytecode_db: false, is_verified_via_verifier_alliance: false,
    sourcify_repo_url: `https://repo.sourcify.dev/${chainId}/${getAddress(address.toLowerCase())}`,
    // Only the index knows these.
    is_changed_bytecode: null, is_blueprint: null, certified: null, verified_twin_address_hash: null, conflicting_implementations: null, can_be_visualized_via_sol2uml: null,
    _ink_source: "sourcify", _ink_match: { creation: record.creationMatch, runtime: record.runtimeMatch }, _ink_proxy_admin: fact?.admin ?? null,
  };
}

/** A contract without a known source: the shape the index gives, with the bytecode of our node. */
export const unverifiedContract = (fact, implementationName) => ({
  ...proxyFields(fact, implementationName), is_verified: false, deployed_bytecode: fact.code, creation_bytecode: null, creation_status: "success",
  conflicting_implementations: null, _ink_source: "node", _ink_sourcify: "unknown", _ink_proxy_admin: fact.admin,
});

/** One row of the list. Names come from a second read and can be missing: they are then null. */
export function contractRow(item, summary, fact) {
  const known = summary || {};
  return {
    address: { hash: getAddress(item.address.toLowerCase()), name: known.name ?? null, is_contract: fact?.code === undefined ? true : fact.code !== "0x", is_verified: true, ...proxyFields(fact),
      ens_domain_name: null, is_scam: null, metadata: null, reputation: null, private_tags: [], public_tags: [], watchlist_names: [] },
    language: known.language?.toLowerCase() ?? null, compiler_version: compiler(known.compilerVersion), optimization_enabled: summary ? optimization(known).enabled : null,
    has_constructor_args: known.hasConstructorArguments ?? null, verified_at: item.verifiedAt, coin_balance: fact?.balance ?? null,
    certified: null, license_type: null, market_cap: null, reputation: null, transactions_count: null, _ink_source: "sourcify",
  };
}

const VERSION = /^\d+\.\d+\.\d+[a-z\d.-]{0,20}\+commit\.[\da-f]{8}$/i;
/** Compiler lists as their own projects publish them. An empty list leaves the version to be typed. */
export const solidityVersions = value => (Array.isArray(value?.builds) ? value.builds : []).map(build => build?.longVersion).filter(version => VERSION.test(version)).reverse().map(compiler);
export const vyperVersions = value => (Array.isArray(value) ? value : []).map(release => (Array.isArray(release?.assets) ? release.assets : [])
  .map(asset => /^vyper\.(.+)\.linux$/.exec(asset?.name)?.[1]).find(version => VERSION.test(version))).filter(Boolean).map(compiler);

async function mapFew(items, width, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await work(items[index]); }
  }));
  return results;
}

export function createContractsFamily(dependencies) {
  const { chain, chainId, cached, fetchJson, indexSource, explorerApi, dataDir } = dependencies;
  const sourcify = dependencies.sourcify || createSourcify({ chainId, directory: path.join(dataDir, "sourcify") });

  async function list(params, signal) {
    const given = [...params].filter(([, value]) => value !== "");
    const names = given.map(([key]) => key);
    if (names.some(name => !["after_match_id", "q"].includes(name)) || new Set(names).size !== names.length) return undefined;
    const after = params.get("after_match_id") || "", query = (params.get("q") || "").trim();
    if (query) {
      // An address is the one search Sourcify answers exactly.
      if (after || !/^0x[\da-f]{40}$/i.test(query)) return undefined;
      const summary = await sourcify.summary(query, signal);
      if (!summary) return undefined;
      const [fact] = await readContracts(chain, [query], signal).catch(() => []);
      return { items: [contractRow({ address: query, verifiedAt: summary.verifiedAt }, summary, fact)], next_page_params: null, _ink_source: "sourcify" };
    }
    if (after && !/^\d{1,20}$/.test(after)) return undefined;
    return cached(`sourcify-list:${after}`, 60000, async () => {
      // One more than a page tells whether another page follows.
      const found = await sourcify.list({ after, limit: PAGE + 1, signal }), page = found.slice(0, PAGE);
      const [facts, summaries] = await Promise.all([
        readContracts(chain, page.map(item => item.address), signal).catch(() => []),
        mapFew(page, 4, item => sourcify.summary(item.address, signal, item.matchId).catch(() => null)),
      ]);
      return { items: page.map((item, index) => contractRow(item, summaries[index], facts[index])),
        next_page_params: found.length > PAGE ? { after_match_id: page.at(-1).matchId } : null, _ink_source: "sourcify" };
    });
  }

  async function detail(address, suffix, error, signal) {
    const [source, node] = await Promise.allSettled([sourcify.contract(address, signal), readContracts(chain, [address], signal)]);
    const fact = node.status === "fulfilled" ? node.value[0] : undefined;
    const implementationName = async () => fact?.implementation ? (await sourcify.summary(fact.implementation, signal).catch(() => null))?.name : null;
    if (source.status === "fulfilled" && source.value) return verifiedContract(source.value, { chainId, address, fact, implementationName: await implementationName() });
    // The index may know what Sourcify does not. This family is asked again if it fails.
    if (!error && indexSource.usable(`${explorerApi}/${suffix}`)) return undefined;
    if (source.status === "rejected") throw source.reason;
    if (node.status === "rejected") throw node.reason;
    if (fact.code === undefined) throw new Error("Data source unavailable");
    if (fact.code === "0x") throw new UpstreamHttpError(404);
    return unverifiedContract(fact, await implementationName());
  }

  async function config(error) {
    if (!error && verificationDestination(indexSource) === "blockscout") return undefined;
    const versions = (key, url, read) => cached(`compilers:${key}`, DAY, async () => {
      const found = read(await fetchJson(url));
      if (!found.length) throw new Error("No compiler version published");
      return found;
    }).catch(() => []);
    const [solidity, vyper] = await Promise.all([
      versions("solidity", "https://binaries.soliditylang.org/linux-amd64/list.json", solidityVersions),
      versions("vyper", "https://api.github.com/repos/vyperlang/vyper/releases?per_page=100", vyperVersions),
    ]);
    return { verification_options: ["standard-input", "vyper-standard-input", "solidity-metadata"], solidity_compiler_versions: solidity, vyper_compiler_versions: vyper,
      solidity_evm_versions: [], vyper_evm_versions: [], license_types: {}, is_rust_verifier_microservice_enabled: false, _ink_destination: "sourcify" };
  }

  return {
    name: "contracts", policy: "node-first",
    match: suffix => suffix === LIST || suffix === CONFIG || DETAIL.test(suffix),
    answer: async ({ suffix, params, error, signal }) => {
      if (suffix === LIST) {
        try { return await list(params, signal); }
        // Sourcify is down: the index lists the contracts it verified itself. The page names the source it got.
        catch (failure) { if (!error && !params.get("after_match_id") && indexSource.usable(`${explorerApi}/${suffix}`)) return undefined; throw failure; }
      }
      if (suffix === CONFIG) return config(error);
      const address = DETAIL.exec(suffix)?.[1];
      return address ? detail(address, suffix, error, signal) : undefined;
    },
    // `/api/search` needs the token universe and Sourcify, which only the families receive.
    search: createSearch({ ...dependencies, sourcify }),
  };
}
