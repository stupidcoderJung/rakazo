import { STOPPED_HELPER_RESULT } from "@rakazo/core";

/**
 * Bots name pages inside their words as `[title](page:id)`, which whole-value ids miss. Any
 * block's text can carry one (a reply, an ask, a message to another bot), so every string is
 * rewritten.
 */
export function remapPageLinks(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string")
    return value.replace(
      /\(page:([A-Za-z0-9_-]{1,64})\)/g,
      (_link, id: string) => `(page:${ids.get(id) ?? id})`,
    );
  if (Array.isArray(value)) return value.map((item) => remapPageLinks(item, ids));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, remapPageLinks(item, ids)]),
    );
  return value;
}

/** No run comes across with an archive, so a helper card still working there shows as stopped. */
export function settleRunningHelpers(blocks: unknown[]): unknown[] {
  return blocks.map((block) =>
    block &&
    typeof block === "object" &&
    "kind" in block &&
    block.kind === "subagent" &&
    "status" in block &&
    block.status === "running"
      ? { ...block, status: "failed", result: STOPPED_HELPER_RESULT }
      : block,
  );
}
