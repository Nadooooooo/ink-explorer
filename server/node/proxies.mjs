// What our node states about a contract now, and where a proxy keeps the code it runs. Read for several
// contracts in one request, by the pages of addresses and those of verified contracts.
import { getAddress } from "ethers";

// The slots that name a proxy's target, in the order they are believed: EIP-1967, its beacon, and the
// slot OpenZeppelin used before it (among others for USDC).
const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";
const BEACON_SLOT = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";
const OPENZEPPELIN_SLOT = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3";
const IMPLEMENTATION_CALL = "0x5c60da1b";
const WORD = /^0x[\da-f]{64}$/i;
const word = value => typeof value === "string" && /^0x0{24}[\da-f]{40}$/i.test(value) && !/^0x0+$/.test(value) ? getAddress(`0x${value.slice(26).toLowerCase()}`) : null;

/** The target written in the code itself: a minimal proxy (EIP-1167) or a delegated account (EIP-7702). */
export function codeTarget(code) {
  const clone = /^0x363d3d373d3d3d363d73([\da-f]{40})5af43d82803e903d91602b57fd5bf3/i.exec(code), delegate = /^0xef0100([\da-f]{40})$/i.exec(code);
  const found = clone || delegate;
  return found && { type: clone ? "eip1167" : "eip7702", address: getAddress(`0x${found[1].toLowerCase()}`) };
}

/**
 * `{ code, balance, admin, proxyType, implementation, unread }` for each address, in the order asked and
 * at the block `at`. A value the node did not give is undefined; `code` is "0x" for an address without
 * any. `unread` is true when the node left open whether, or to where, the contract is a proxy.
 */
export async function readContracts(chain, addresses, { at = "latest", signal } = {}) {
  const reads = address => [["eth_getCode", [address, at]], ["eth_getBalance", [address, at]],
    ...[IMPLEMENTATION_SLOT, ADMIN_SLOT, BEACON_SLOT, OPENZEPPELIN_SLOT].map(slot => ["eth_getStorageAt", [address, slot, at]])];
  const answers = await chain.batch(addresses.flatMap(reads), signal);
  const facts = addresses.map((_, index) => {
    const [code, balance, implementation, admin, beacon, older] = answers.slice(index * 6, index * 6 + 6);
    const fact = { code: typeof code === "string" && /^0x(?:[\da-f]{2})*$/i.test(code) ? code : undefined,
      balance: typeof balance === "string" && /^0x[\da-f]{1,64}$/i.test(balance) ? String(BigInt(balance)) : undefined, admin: word(admin), proxyType: null, implementation: null, unread: false };
    const fixed = codeTarget(fact.code);
    if (fixed) return Object.assign(fact, { proxyType: fixed.type, implementation: fixed.address });
    fact.unread = ![implementation, beacon, older].every(value => typeof value === "string" && WORD.test(value));
    if (word(implementation)) Object.assign(fact, { proxyType: "eip1967", implementation: word(implementation) });
    else if (word(beacon)) Object.assign(fact, { proxyType: "eip1967_beacon", beacon: word(beacon) });
    else if (word(older)) Object.assign(fact, { proxyType: "eip1967_oz", implementation: word(older) });
    return fact;
  });
  const beacons = facts.filter(fact => fact.beacon);
  if (beacons.length) {
    // Each call has its own gas, so that a hostile beacon only fails itself.
    const targets = await chain.batch(beacons.map(fact => ["eth_call", [{ to: fact.beacon, data: IMPLEMENTATION_CALL, gas: "0x7a120" }, at]]), signal).catch(() => null);
    beacons.forEach((fact, index) => { if (targets) fact.implementation = word(targets[index]); else fact.unread = true; });
  }
  return facts;
}
