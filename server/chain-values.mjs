// How the values of the chain are checked when they are read, and written in the answers of this API.

export const ZERO_ADDRESS = `0x${"0".repeat(40)}`;
/** Wrapped Ether, at the same address on every OP-stack chain. */
export const WETH = "0x4200000000000000000000000000000000000006";

export const isAddress = value => typeof value === "string" && /^0x[\da-f]{40}$/i.test(value);
export const isHash = value => typeof value === "string" && /^0x[\da-f]{64}$/i.test(value);
/** Bytes of any length, in whole bytes. */
export const isData = value => typeof value === "string" && /^0x(?:[\da-f]{2})*$/i.test(value);
export const same = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/** A JSON-RPC quantity as the specification writes it, without leading zeros. Null for anything else. */
export const quantity = value => typeof value === "string" && value.length <= 66 && /^0x(?:0|[1-9a-f][\da-f]*)$/i.test(value) ? BigInt(value) : null;
/** The same, but leading zeros are read too: some values come as fixed words. */
export const paddedQuantity = value => typeof value === "string" && /^0x[\da-f]{1,64}$/i.test(value) ? BigInt(value) : null;
const safeInteger = value => value !== null && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
export const integer = value => safeInteger(quantity(value));
export const paddedInteger = value => safeInteger(paddedQuantity(value));
export const toHex = value => `0x${value.toString(16)}`;

/** One argument of a contract call: 32 bytes, without the prefix. */
export const word = value => BigInt(value).toString(16).padStart(64, "0");
/** The number a contract answered in one word of 32 bytes, or null. */
export const wordValue = data => isHash(data) ? BigInt(data) : null;

/** The time of a block, in seconds, as the index writes it: with six decimals. */
export const isoTime = seconds => new Date(seconds * 1000).toISOString().replace("Z", "000Z");
