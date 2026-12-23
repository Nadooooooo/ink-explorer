// Transactions answered from the chain itself. See families.mjs for the contract.
export function createTransactionsFamily(_dependencies) {
  return { name: "transactions", policy: "index-first", match: _suffix => false, answer: async () => undefined };
}
