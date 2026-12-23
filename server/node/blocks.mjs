// Blocks answered from the chain itself. See families.mjs for the contract.
export function createBlocksFamily(_dependencies) {
  return { name: "blocks", policy: "index-first", match: _suffix => false, answer: async () => undefined };
}
