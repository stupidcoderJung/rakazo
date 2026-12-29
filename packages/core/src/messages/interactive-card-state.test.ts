import { expect, it } from "vitest";
import { isToolQuestionOpen } from "./interactive-card-state.js";

it("closes pending questions at the deadline and ignores unrelated blocks", () => {
  const expiresAt = "2026-01-01T00:00:00Z";
  const now = Date.parse(expiresAt);
  const question = { kind: "tool_question", status: "pending", expiresAt };
  expect(isToolQuestionOpen(question, now - 1)).toBe(true);
  expect(isToolQuestionOpen(question, now)).toBe(false);
  expect(isToolQuestionOpen({ ...question, status: "accepted" }, now - 1)).toBe(false);
  expect(isToolQuestionOpen({ ...question, kind: "ask" }, now - 1)).toBe(false);
});
