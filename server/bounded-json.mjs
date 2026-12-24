/**
 * The JSON body of an answer from outside, read no further than `limit` bytes. An answer does not always
 * state its length, and may state a wrong one: what counts is what arrives.
 * @param {() => Error} tooLarge  the error of a body beyond the limit
 */
export async function boundedJson(response, limit, tooLarge) {
  if (Number(response.headers.get("content-length")) > limit) { await response.body?.cancel(); throw tooLarge(); }
  const chunks = [];
  let size = 0;
  // Leaving the loop by an error also closes the connection.
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}
