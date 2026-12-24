/** Keeps `value` as the newest entry of `map`, and at most `limit` entries: the oldest one goes first. */
export function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}
