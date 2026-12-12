import { TeamPlanChangeSchema, TeamPlanSchema } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { changeTeamPlan, dependentTasks, pastTeamSteps, teamBudgetCents } from "./team-plan.js";

const team = {
  name: "Newsletter",
  members: ["editor", "writer"].map((botId) => ({ botId, role: "" })),
  peerLinks: [],
};
const plan = TeamPlanSchema.parse({ tasks: [], applied: [] });
const task = (key: string, ...dependsOn: string[]) => ({
  key,
  purpose: key,
  deliverable: "Draft",
  botId: "writer",
  dependsOn,
});
function propose(...tasks: unknown[]) {
  return changeTeamPlan(plan, team, TeamPlanChangeSchema.parse({ tasks }), new Map());
}

it("checks the whole proposal before releasing even unrelated work", () => {
  expect(propose(task("news"), task("copy", "cover"), task("cover", "copy")).error).toContain(
    "copy → cover → copy",
  );
  expect(propose(task("copy", "old")).error).toContain("old");
  expect(propose(task("copy"), task("copy")).error).toContain("already exists");
  expect(propose(task("copy", "news", "news"), task("news")).error).toContain("Duplicate");
  expect(propose({ ...task("story"), botId: "outside" }).error).toContain("story");
});

it("accepts forward references without releasing blocked tasks", () => {
  const first = propose(task("layout", "copy", "cover"), task("copy"), task("cover"));
  expect(first.ready?.map((t) => t.key)).toEqual(["copy", "cover"]);
  expect(plan.tasks).toEqual([]);
});

it("refuses to overwrite an accepted attempt or review an old one", () => {
  const saved = TeamPlanSchema.parse({
    tasks: [{ ...task("story"), attempts: [{ runId: "a" }, { runId: "b" }] }],
    applied: [],
  });
  const results = new Map([
    ["a", "first"],
    ["b", "second"],
  ]);
  const review = (attempt: number) =>
    TeamPlanChangeSchema.parse({ reviews: [{ key: "story", attempt, decision: "accept" }] });
  expect(changeTeamPlan(saved, team, review(1), results).error).toBeTruthy();
  const accepted = changeTeamPlan(saved, team, review(2), results);
  expect(accepted.tasks?.[0]?.acceptedRunId).toBe("b");
  expect(saved.tasks[0]?.acceptedRunId).toBeUndefined();
  expect(
    changeTeamPlan({ ...saved, tasks: accepted.tasks! }, team, review(2), results).error,
  ).toBeTruthy();
});

it("keeps accepted results on hold until the task resumes", () => {
  const tasks = TeamPlanSchema.shape.tasks.parse([
    { ...task("layout", "article"), attempts: [] },
    { ...task("article"), attempts: [{ runId: "a" }], paused: true },
    { ...task("cover"), attempts: [{ runId: "b" }] },
  ]);
  const change = TeamPlanChangeSchema.parse({
    reviews: [{ key: "article", decision: "accept", attempt: 1 }],
  });
  const reviewed = changeTeamPlan({ ...plan, tasks }, team, change, new Map([["a", "Draft"]]));
  expect(reviewed.ready).toEqual([]);
  expect(reviewed.tasks?.[1]?.acceptedRunId).toBe("a");
  const resumed = reviewed.tasks!.map((t) => ({ ...t, paused: false }));
  expect(
    changeTeamPlan(
      { ...plan, tasks: resumed },
      team,
      { tasks: [], reviews: [] },
      new Map(),
    ).ready?.map((t) => t.key),
  ).toEqual(["layout"]);
});

it("routes a third revision to the requester and does not assign again", () => {
  const tasks = TeamPlanSchema.shape.tasks.parse([
    { ...task("article"), attempts: ["a", "b", "c"].map((runId) => ({ runId })) },
  ]);
  const change = TeamPlanChangeSchema.parse({
    reviews: [{ key: "article", decision: "revise", attempt: 3, reason: "Check the date" }],
  });
  const reviewed = changeTeamPlan({ ...plan, tasks }, team, change, new Map([["c", "Draft"]]));
  expect(reviewed.ready).toEqual([]);
  expect(reviewed.tasks?.[0]?.decisionReason).toBe("Check the date");
  expect(
    changeTeamPlan({ ...plan, tasks: reviewed.tasks! }, team, change, new Map([["c", "Draft"]]))
      .error,
  ).toBeTruthy();
});

it("retires replies recursively, preserving separate assignments and independent results", () => {
  const tasks = TeamPlanSchema.shape.tasks.parse([
    { ...task("publish", "layout"), attempts: [] },
    { ...task("layout", "article", "cover"), attempts: [] },
    { ...task("cover"), attempts: [{ runId: "cover" }] },
    { ...task("article"), attempts: [{ runId: "a" }, { runId: "b" }] },
  ]);
  expect(dependentTasks(tasks, "article").map((t) => t.key)).toEqual(["publish", "layout"]);
  expect(
    pastTeamSteps(
      [
        { id: "cover", parentRunId: "answer" },
        { id: "answer", parentRunId: "question" },
        { id: "question", parentRunId: "a" },
        { id: "b", parentRunId: "answer" },
      ],
      tasks,
    ),
  ).toEqual(new Set(["a", "question", "answer"]));
});

it("distinguishes removing a limit from an invalid currency edit", () => {
  expect(teamBudgetCents("")).toBeNull();
  expect(teamBudgetCents(" 0.29 ")).toBe(29);
  expect(teamBudgetCents("10,5")).toBe(1050);
  for (const bad of ["0", "-1", "NaN", "1.234", "1e5", "1000001"])
    expect(teamBudgetCents(bad)).toBeUndefined();
});
