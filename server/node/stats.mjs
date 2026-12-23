// Stats answered from the chain itself. See families.mjs for the contract.
export function createStatsFamily(_dependencies) {
  return { name: "stats", policy: "index-first", match: _suffix => false, answer: async () => undefined };
}
