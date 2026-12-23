// Events every reader may decode without an ABI: the token standards, and Wrapped Ether at its fixed
// OP-stack address. Anything else, or anything malformed, stays undecoded: a name is never guessed.
import { Interface } from "ethers";

/**
 * How far back a recent list goes. The node keeps about 10,000 blocks of logs: staying just inside keeps
 * a list readable while it is paged. Every page states this same span.
 */
export const LOG_WINDOW = 9900;

export const ZERO = `0x${"0".repeat(40)}`;
export const WETH = "0x4200000000000000000000000000000000000006";
const standards = new Interface([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
  "event ApprovalForAll(address indexed owner, address indexed operator, bool approved)",
  "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)",
  "event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)",
  "event URI(string value, uint256 indexed id)",
]);
// ERC-721 shares two signatures with ERC-20 and indexes the token id: one more topic, no data.
const nft = new Interface([
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)",
]);
const weth = new Interface(["event Deposit(address indexed dst, uint256 wad)", "event Withdrawal(address indexed src, uint256 wad)"]);

const topicOf = (contract, name) => contract.getEvent(name).topicHash;
export const TRANSFER = topicOf(standards, "Transfer"), TRANSFER_SINGLE = topicOf(standards, "TransferSingle"), TRANSFER_BATCH = topicOf(standards, "TransferBatch");
export const WETH_DEPOSIT = topicOf(weth, "Deposit"), WETH_WITHDRAWAL = topicOf(weth, "Withdrawal");

const isLog = log => log && typeof log === "object" && /^0x[\da-f]{40}$/i.test(log.address || "") && Array.isArray(log.topics) && log.topics.length <= 4 &&
  log.topics.every(topic => /^0x[\da-f]{64}$/i.test(topic || "")) && typeof log.data === "string" && /^0x(?:[\da-f]{2})*$/i.test(log.data);

function parse(log) {
  if (!isLog(log) || !log.topics.length) return null;
  for (const contract of log.address.toLowerCase() === WETH ? [standards, nft, weth] : [standards, nft]) {
    const event = contract.getEvent(log.topics[0]);
    if (!event || event.inputs.filter(input => input.indexed).length !== log.topics.length - 1) continue;
    // Fixed-size arguments leave no room for doubt: any other length is another event.
    const plain = event.inputs.filter(input => !input.indexed);
    if (plain.every(input => /^(?:address|uint256|bool)$/.test(input.type)) && log.data.length !== 2 + 64 * plain.length) continue;
    // An address topic holds twenty bytes; more is not an address.
    const indexed = event.inputs.filter(input => input.indexed);
    if (indexed.some((input, index) => input.type === "address" && !/^0x0{24}/.test(log.topics[index + 1]))) continue;
    try { return { event, values: contract.decodeEventLog(event, log.data, log.topics).toArray().map(value => value?.toArray ? value.toArray() : value) }; }
    catch { return null; }
  }
  return null;
}

const plainValue = value => Array.isArray(value) ? value.map(String) : typeof value === "bigint" ? String(value) : value;

/** The `decoded` object of the index for one log, or null when the event is not one of the standards. */
export function decodeEvent(log) {
  const found = parse(log);
  if (!found) return null;
  const { event, values } = found;
  return {
    abi: { anonymous: false, inputs: event.inputs.map(({ indexed, name, type }) => ({ indexed: Boolean(indexed), internalType: type, name, type })), name: event.name, type: "event" },
    method_call: `${event.name}(${event.inputs.map(input => `${input.type} ${input.indexed ? "indexed " : ""}${input.name}`).join(", ")})`,
    method_id: event.topicHash.slice(2, 10),
    parameters: event.inputs.map(({ indexed, name, type }, index) => ({ indexed: Boolean(indexed), name, type, value: plainValue(values[index]) })),
  };
}

/** Every event that can move a token of these standards. */
export const transferTopics = standards => [...(standards.includes("ERC-20") || standards.includes("ERC-721") ? [TRANSFER] : []), ...(standards.includes("ERC-20") ? [WETH_DEPOSIT, WETH_WITHDRAWAL] : []),
  ...(standards.includes("ERC-1155") ? [TRANSFER_SINGLE, TRANSFER_BATCH] : [])];

const party = topic => /^0x0{24}/.test(topic) ? `0x${topic.slice(26).toLowerCase()}` : null;
/** The token standard of a movement, or null. Read from the shape alone: a search asks this of many thousand logs. */
export function transferStandard(log) {
  const topics = log?.topics, first = topics?.[0]?.toLowerCase(), words = (log?.data?.length - 2) / 64;
  if (first === TRANSFER) return topics.length === 3 && words === 1 ? "ERC-20" : topics.length === 4 && words === 0 ? "ERC-721" : null;
  if (first === TRANSFER_SINGLE) return topics.length === 4 && words === 2 ? "ERC-1155" : null;
  if (first === TRANSFER_BATCH) return topics.length === 4 && words >= 4 ? "ERC-1155" : null;
  return (first === WETH_DEPOSIT || first === WETH_WITHDRAWAL) && topics.length === 2 && words === 1 && log.address?.toLowerCase() === WETH ? "ERC-20" : null;
}

/**
 * Token movements of one log: { standard, from, to, value, tokenId, batchIndex }. A batch gives one
 * movement for each token id, as the index lists them. Wrapping and unwrapping ether count as a
 * mint and a burn, again as in the index.
 */
export function logTransfers(log) {
  const standard = transferStandard(log);
  if (!standard || !isLog(log)) return [];
  const [first, ...topics] = log.topics.map(topic => topic.toLowerCase()), word = index => String(BigInt(`0x${log.data.slice(2 + 64 * index, 66 + 64 * index)}`));
  const move = (from, to, value, tokenId = null, batchIndex = null) => from && to ? [{ standard, from, to, value, tokenId, batchIndex }] : [];
  if (first === TRANSFER) return standard === "ERC-721" ? move(party(topics[0]), party(topics[1]), null, String(BigInt(topics[2]))) : move(party(topics[0]), party(topics[1]), word(0));
  if (first === WETH_DEPOSIT) return move(ZERO, party(topics[0]), word(0));
  if (first === WETH_WITHDRAWAL) return move(party(topics[0]), ZERO, word(0));
  if (first === TRANSFER_SINGLE) return move(party(topics[1]), party(topics[2]), word(1), word(0));
  const found = parse(log);
  if (!found || found.values[3].length !== found.values[4].length) return [];
  return found.values[3].flatMap((id, index) => move(party(topics[1]), party(topics[2]), String(found.values[4][index]), String(id), index));
}

/** What the index calls each movement. */
export const transferKind = ({ from, to }) => from === ZERO ? to === ZERO ? "token_spawning" : "token_minting" : to === ZERO ? "token_burning" : "token_transfer";

// ERC-4337: one event for each user operation, trusted only from the published EntryPoint contracts.
const entryPoint = new Interface(["event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)"]);
export const ENTRY_POINTS = new Map([
  ["0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789", "v0.6"],
  ["0x0000000071727de22e5e9d8baf0edac6f37da032", "v0.7"],
  ["0x4337084d9e255ff0702461cf8895ce9e3b5ff108", "v0.8"],
]);
/** null: not a user operation. undefined: one from a contract this explorer does not know. */
export function logUserOperation(log) {
  const event = entryPoint.getEvent("UserOperationEvent");
  if (!isLog(log) || log.topics[0]?.toLowerCase() !== event.topicHash) return null;
  const version = ENTRY_POINTS.get(log.address.toLowerCase());
  if (!version || log.topics.length !== 4 || log.data.length !== 2 + 64 * 4) return undefined;
  try {
    const values = entryPoint.decodeEventLog(event, log.data, log.topics);
    return { hash: values.userOpHash, sender: values.sender, success: values.success, fee: String(values.actualGasCost), version };
  } catch { return undefined; }
}
