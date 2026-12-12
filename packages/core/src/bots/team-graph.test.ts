import type { TeamStep } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { currentTeamStep, teamGraph } from "./team-graph.js";

it("keeps questions with the task, preserves both branches and separates lead work from review", () => {
  function step(id: string, parentRunId: string | null, intent?: TeamStep["intent"]): TeamStep {
    return {
      id,
      parentRunId,
      intent,
      botId: id,
      attempts: 1,
      createdAt: "",
      startedAt: null,
      completedAt: null,
      status: id === "ask" ? "waiting_input" : "completed",
      instruction: "",
      result: "",
      replyToMessageId: null,
      sourceMessageId: null,
    };
  }
  const steps = [
    step("article", "lead", "request"),
    step("lead", null),
    step("cover", "lead", "request"),
    step("ask", "cover", "question"),
    step("answer", "ask", "result"),
    step("review", "article", "result"),
  ];
  const graph = teamGraph(steps);
  expect(graph.map((n) => [n.step.id, n.parentId, n.level])).toEqual([
    ["lead", null, 0],
    ["article", "lead", 1],
    ["cover", "lead", 1],
    ["review", "article", 2],
  ]);
  expect(graph[2]!.messages.map((m) => m.id)).toEqual(["cover", "ask", "answer"]);
  expect(currentTeamStep(graph[2]!).id).toBe("ask");
});
