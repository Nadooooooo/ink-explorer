// What the families of node answers check in the parameters of a request. A parameter they do not know
// is never ignored: the request is then left to the index.

/** Rows of a page, as the index gives them. */
export const PAGE_SIZE = 50;

/** Whether every parameter given is one of `names`. */
export const onlyKnown = (params, names) => [...params.keys()].every(name => names.includes(name));

/** A page position from the parameters of the index: all its parts, or none (null). undefined: not understood. */
export function position(params, names) {
  const values = names.map(name => params.get(name));
  if (values.every(value => value === null)) return null;
  return values.every(value => /^\d{1,15}$/.test(value ?? "")) ? values.map(Number) : undefined;
}
