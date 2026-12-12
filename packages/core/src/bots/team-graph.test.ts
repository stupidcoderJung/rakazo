import type { TeamStep } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { currentTeamStep, teamGraph, teamTransfers } from "./team-graph.js";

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
  const lead = graph[0]!;
  const cover = graph[2]!;
  expect(teamTransfers(lead, cover)).toEqual([]);
  const delivered = { id: "attachment", name: "brief" };
  const transfer = (id: string, senderId: string, botId: string, at: string) => ({
    ...step(id, "cover"),
    botId,
    senderId,
    sourceMessageId: id,
    receivedAt: at,
    instruction: id,
    result: "private",
    files: [delivered],
    receivedFiles: id === "ask" ? [delivered] : [],
  });
  const messages = [
    transfer("answer", "lead", "cover", "3"),
    transfer("ask", "cover", "lead", "2"),
    transfer("peer", "cover", "other", "1"),
  ];
  expect(teamTransfers(lead, { ...cover, messages })).toEqual([
    { id: "ask", at: "2", text: "ask", from: "cover", to: "lead", files: [delivered] },
    { id: "answer", at: "3", text: "answer", from: "lead", to: "cover", files: [] },
  ]);
  const planned = teamGraph(
    steps,
    ["article", "cover", "join"].map((key) => ({
      key,
      purpose: key,
      deliverable: key,
      botId: key,
      requiredTools: [],
      dependsOn: key === "join" ? ["article", "cover"] : [],
      attempts: key === "join" ? [] : [{ runId: key }],
    })),
  );
  expect(planned.find((n) => n.task?.key === "join")).toMatchObject({
    inputs: ["article", "cover"],
    level: 2,
    planned: true,
    messages: [],
  });
  expect(planned.map((n) => n.step.id)).toEqual(["lead", "article", "cover", "pending.join"]);
  expect(planned[1]!.messages.map((m) => m.id)).toEqual(["article", "review"]);
});
