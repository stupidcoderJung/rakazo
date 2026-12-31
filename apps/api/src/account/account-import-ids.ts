/** Replaces every string that is exactly a mapped id; ids are random, so text never collides. */
export function remapIds(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => remapIds(item, ids));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, remapIds(item, ids)]),
    );
  return value;
}

/** Built-in skills keep their ids; one the archive does not carry drops out of the limit. */
export function remapSkillIds(skillIds: string[], ids: ReadonlyMap<string, string>): string[] {
  const kept = skillIds.flatMap((id) => (id.startsWith("builtin:") ? id : (ids.get(id) ?? [])));
  return [...new Set(kept)];
}
