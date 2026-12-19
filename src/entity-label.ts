type Entity = Record<string, any> | string | null | undefined;

/** The name a reader knows for an address: ENS, public label, implementation, then contract. */
export function labelOf(value: Entity) {
  return typeof value === "object"
    ? value?.ens_domain_name || value?.metadata?.tags?.find((tag: Record<string, any>) => tag.tagType === "name")?.name || value?.implementations?.find((item: Record<string, any>) => item.name)?.name || value?.name
    : null;
}
