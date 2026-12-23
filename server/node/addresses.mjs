// Addresses answered from the chain itself. See families.mjs for the contract.
export function createAddressesFamily(_dependencies) {
  return { name: "addresses", policy: "index-first", match: _suffix => false, answer: async () => undefined };
}
