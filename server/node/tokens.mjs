// Tokens answered from the chain itself. See families.mjs for the contract.
export function createTokensFamily(_dependencies) {
  return { name: "tokens", policy: "index-first", match: _suffix => false, answer: async () => undefined };
}
