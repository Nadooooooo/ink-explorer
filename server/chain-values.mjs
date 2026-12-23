// How the values of the chain are written in the answers of this API.

/** The time of a block, in seconds, as the index writes it: with six decimals. */
export const isoTime = seconds => new Date(seconds * 1000).toISOString().replace("Z", "000Z");
