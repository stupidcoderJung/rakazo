import { expect, it } from "vitest";
import {
  addFlowTask,
  checkTeamFlow,
  flowStructure,
  removeFlowTask,
  updateFlowTask,
} from "./team-flow.js";
import { instantiateTeam, teamTemplate } from "./team-template.js";

const team = {
  name: "Newsletter",
  members: ["chief", "artist", "writer"].map((botId) => ({ botId, role: botId })),
  peerLinks: [],
};
const tasks = ["story", "cover", "layout"].map((key, i) => ({
  key,
  botId: i === 1 ? "artist" : "writer",
  purpose: "Private",
  deliverable: "Draft",
  dependsOn: i === 2 ? ["story", "cover"] : [],
  requiredTools: [],
  attempts: [{ runId: key }],
  acceptedRunId: key,
}));
it("imports topology without source material and edits a separate draft", () => {
  const draft = flowStructure(tasks, team);
  expect(draft.tasks[0]).toEqual({
    key: "story",
    botId: "writer",
    purpose: "",
    deliverable: "",
    dependsOn: [],
    requiredTools: [],
  });
  const sequence = updateFlowTask(draft, "cover", { dependsOn: ["story"] });
  expect(tasks[1]?.dependsOn).toEqual([]);
  expect(removeFlowTask(sequence, "story").tasks[0]?.dependsOn).toEqual([]);
  expect(addFlowTask(sequence).tasks.at(-1)?.key).toBe("step1");
  expect(checkTeamFlow(draft, team)).toHaveProperty("error");
});
it("identifies unreachable tasks and checks assignees before publication", () => {
  const draft = { tasks: tasks.map(({ attempts: _a, acceptedRunId: _r, ...task }) => task) };
  expect(checkTeamFlow(draft, team).tasks?.length).toBe(3);
  for (const patch of [
    { botId: "chief" },
    { botId: "missing" },
    { dependsOn: ["layout"] },
    { dependsOn: ["missing"] },
    { requiredTools: ["missing"] },
  ]) {
    expect(checkTeamFlow(updateFlowTask(draft, "story", patch), team)).toHaveProperty("error");
  }
});

it("renumbers roles, reports and branches without transferring private labels or authorizations", () => {
  const original = {
    name: "Team",
    acceptFrom: ["partner"],
    members: [
      { botId: "root", role: "" },
      { botId: "assistant", role: "Lead" },
      { botId: "contributor", managerId: "assistant", role: "" },
      { botId: "checker", role: "Review" },
    ],
    peerLinks: [["assistant", "checker"] as [string, string]],
  };
  const branch = {
    ...tasks[0]!,
    botId: "assistant",
    criterion: { kind: "choice" as const, question: "Private question" },
  };
  const template = teamTemplate(original, {
    tasks: [
      branch,
      {
        ...tasks[1]!,
        botId: "checker",
        dependsOn: [branch.key],
        when: { key: branch.key, yes: true },
      },
    ],
  })!;
  const result = instantiateTeam(template, "Copy", ["a", "b", "c", "d"])!;
  expect(result.definition).toEqual({
    name: "Copy",
    members: [
      { botId: "a", role: "" },
      { botId: "b", role: "Lead" },
      { botId: "c", role: "", managerId: "b" },
      { botId: "d", role: "Review" },
    ],
    peerLinks: [["b", "d"]],
  });
  expect(result.draft.tasks[0]?.criterion).toEqual({ kind: "choice", question: "" });
  expect(result.draft.tasks[1]).toMatchObject({
    botId: "d",
    dependsOn: ["step1"],
    when: { key: "step1", yes: true },
  });
  expect(teamTemplate(original, { tasks: [{ ...branch, botId: "contributor" }] })).toBeUndefined();
  expect(instantiateTeam(template, "Copy", ["a", "b", "c"])).toBeUndefined();
});
