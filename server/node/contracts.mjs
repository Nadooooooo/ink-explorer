// Contracts answered from the chain itself. See families.mjs for the contract.
export function createContractsFamily(_dependencies) {
  return { name: "contracts", policy: "index-first", match: _suffix => false, answer: async () => undefined };
}
