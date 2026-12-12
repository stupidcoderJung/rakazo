import { TeamPlanChangeSchema, TeamPlanSchema } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { changeTeamPlan } from "./team-plan.js";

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
