// Explorer answers read from the chain itself. Each family owns some `/api/explorer/<suffix>` paths.
//
// A family is `{ name, policy, match(suffix), answer(context) }`:
//   policy "node-first"   our node is the source; the index is not asked for these paths.
//   policy "index-first"  the index is richer; the node answers when the index is closed, fails, or
//                         when credits must be kept for what only the index knows.
//   match(suffix)         true for the paths this family can answer (suffix has no leading slash).
//   answer({suffix, params, error, signal})
//                         the answer in the shape the index gives for that path, so that pages need no
//                         second code path; fields the node cannot know are null, never invented.
//                         Return undefined to decline (the request then follows the index path).
//                         Mark objects read from the node with `_ink_source: "node"`.
//
// Dependencies given to each factory are listed in server.mjs (`nodeDependencies`).
import { createBlocksFamily } from "./blocks.mjs";
import { createTransactionsFamily } from "./transactions.mjs";
import { createAddressesFamily } from "./addresses.mjs";
import { createTokensFamily } from "./tokens.mjs";
import { createContractsFamily } from "./contracts.mjs";
import { createStatsFamily } from "./stats.mjs";
import { createTokenUniverse } from "./token-universe.mjs";

export function createFamilies(dependencies) {
  // `tokens` is the token universe (token-universe.mjs), shared by every family.
  const shared = { ...dependencies, tokens: createTokenUniverse(dependencies) };
  const families = [createStatsFamily, createBlocksFamily, createTransactionsFamily, createAddressesFamily, createTokensFamily, createContractsFamily]
    .map(create => create(shared));
  return { find: suffix => families.find(family => family.match(suffix)) || null, families };
}
