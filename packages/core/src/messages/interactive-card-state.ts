/** True while a tool_question block is still pending and has not passed its expiresAt deadline. */
export function isToolQuestionOpen(
  block: { kind: string; status?: string; expiresAt?: string },
  nowMs = Date.now(),
): boolean {
  if (block.kind !== "tool_question" || block.status !== "pending") return false;
  if (block.expiresAt === undefined) return true;
  const expiresAtMs = Date.parse(block.expiresAt);
  return !Number.isFinite(expiresAtMs) || expiresAtMs > nowMs;
}
