import { expect, it } from "vitest";
import {
  addFlowTask,
  checkTeamFlow,
  flowStructure,
  removeFlowTask,
  updateFlowTask,
} from "./team-flow.js";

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
