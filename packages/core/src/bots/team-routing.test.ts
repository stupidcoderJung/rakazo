import type { TeamFlowTask, TeamPlanTask } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { checkTeamFlow } from "./team-flow.js";
import { changeTeamPlan } from "./team-plan.js";

const team = {
  name: "Review",
  members: ["chef", "cook"].map((botId) => ({ botId, role: botId })),
  peerLinks: [],
};
function task(
  key: string,
  dependsOn: string[] = [],
  data: Partial<TeamFlowTask> = {},
): TeamFlowTask {
  return {
    key,
    botId: "cook",
    purpose: key,
    deliverable: "Draft",
    requiredTools: [],
    dependsOn,
    ...data,
  };
}
const branching = (kind: "choice" | "approval" | "result") => [
  task("merge", ["title", "retouch"]),
  task("photo", ["check"], { when: { key: "check", yes: true } }),
  task("title", ["check"], { when: { key: "check", yes: false } }),
  task("retouch", ["photo"]),
  task("check", [], { criterion: { kind, question: "Use a photo?" } }),
];
function review(tasks: TeamPlanTask[], key: string, outcome?: boolean, approval?: boolean) {
  const item = tasks.find((t) => t.key === key)!;
  const runId = key + item.attempts.length;
  item.attempts.push({ runId, round: item.round });
  delete item.replacementPending;
  return changeTeamPlan(
    { tasks, applied: [] },
    team,
    { tasks: [], reviews: [{ key, attempt: item.attempts.length, decision: "accept", outcome }] },
    new Map([[runId, "ok"]]),
    approval === undefined ? undefined : new Map([[runId, approval]]),
  );
}
it.each(["choice", "result", "approval"] as const)("holds a missing %s before a fork", (kind) => {
  const checked = checkTeamFlow({ tasks: branching(kind) }, team);
  const next = review(checked.tasks!, "check");
  expect(next.ready).toEqual([]);
  expect(next.tasks?.at(-1)?.choicePending).toBe(true);
  expect(review(next.tasks!, "check", true).error).toBeTruthy();
});
it("does not let a reviewer override an approval and waits for the selected path only", () => {
  const checked = checkTeamFlow({ tasks: branching("approval") }, team);
  expect(review(checked.tasks!, "check", true, false).error).toBeTruthy();
  const next = review(
    checkTeamFlow({ tasks: branching("approval") }, team).tasks!,
    "check",
    undefined,
    false,
  );
  expect(next.ready?.map((t) => t.key)).toEqual(["title"]);
  expect(next.tasks?.filter((t) => t.pathSkipped).map((t) => t.key)).toEqual(["photo", "retouch"]);
  expect(review(next.tasks!, "title").ready?.map((t) => t.key)).toEqual(["merge"]);
});
it("takes both legs of the selected multi-step branch in order", () => {
  const checked = checkTeamFlow({ tasks: branching("result") }, team);
  const next = review(checked.tasks!, "check", true);
  expect(next.ready?.map((t) => t.key)).toEqual(["photo"]);
  const photo = review(next.tasks!, "photo");
  expect(photo.ready?.map((t) => t.key)).toEqual(["retouch"]);
  expect(review(photo.tasks!, "retouch").ready?.map((t) => t.key)).toEqual(["merge"]);
});
const loop = [
  task("intro"),
  task("draft", ["intro"]),
  task("inspect", ["draft"], {
    criterion: { kind: "result", question: "Ready?", limit: 3, repeatFrom: "draft" },
  }),
  task("deliver", ["inspect"]),
];
it.each([true, false])(
  "repeats only the designated group and stops at success or the limit (%s)",
  (pass) => {
    let step = review(checkTeamFlow({ tasks: loop }, team).tasks!, "intro");
    for (let i = 1; i <= (pass ? 2 : 3); i++) {
      expect(step.ready?.map((t) => t.key)).toEqual(["draft"]);
      const draft = review(step.tasks!, "draft");
      expect(draft.ready?.map((t) => t.key)).toEqual(["inspect"]);
      step = review(draft.tasks!, "inspect", pass && i === 2);
    }
    expect(step.ready?.map((t) => t.key)).toEqual(pass ? ["deliver"] : []);
    expect(step.tasks?.[0]?.attempts).toHaveLength(1);
    expect(step.tasks?.[2]?.attempts.map((a) => [a.round, a.outcome])).toEqual(
      pass
        ? [
            [1, false],
            [2, true],
          ]
        : [
            [1, false],
            [2, false],
            [3, false],
          ],
    );
    expect(!!step.tasks?.[2]?.exhausted).toBe(!pass);
  },
);
it("rejects missing fallbacks, invalid groups, early exits and excess assignments", () => {
  for (const tasks of [
    branching("choice").filter((t) => t.key !== "title"),
    [...loop, task("early", ["draft"])],
    [...loop, ...Array.from({ length: 13 }, (_, i) => task(`extra${i}`))],
    [
      task("draft", [], {
        criterion: { kind: "result", question: "Ready?", repeatFrom: "missing", limit: 2 },
      }),
    ],
  ])
    expect(checkTeamFlow({ tasks }, team).error).toBeTruthy();
});
