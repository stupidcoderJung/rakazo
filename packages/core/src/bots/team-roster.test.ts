import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { expect, it } from "vitest";
import {
  changeTeamManager,
  hasPeerLink,
  newTeamDefinition,
  setPeerLink,
  setTeamLead,
  setTeammate,
  setTeamRole,
  teamManagers,
  teamRecipients,
} from "./team-roster.js";

it("keeps roles scoped to a team and revokes links when a peer leaves or takes the lead", () => {
  let draft = { ...newTeamDefinition(), name: "News" };
  for (const id of ["a", "b", "c", "d"]) draft = setTeammate(draft, id, true);
  draft = setTeamRole(draft, "b", "Writing");
  draft = setPeerLink(setPeerLink(draft, "b", "c", true), "c", "d", true);
  const next = setTeamLead(draft, "b");
  expect(next.members[0]).toEqual({ botId: "b", role: "Writing" });
  expect(next.peerLinks).toEqual([["c", "d"]]);
  expect(hasPeerLink(draft, "c", "b")).toBe(true);
  expect(setTeammate(next, "d", false).peerLinks).toEqual([]);
  expect(BotTeamDefinitionSchema.safeParse(setPeerLink(next, "b", "a", true)).success).toBe(false);
  expect(
    BotTeamDefinitionSchema.safeParse({ ...next, members: [...next.members, ...next.members] })
      .success,
  ).toBe(false);
});

it("allows a lead to delegate and limits peers to the selected lines for material and questions", () => {
  const team = {
    name: "Editorial",
    members: ["lead", "a", "b", "c"].map((botId) => ({ botId, role: "" })),
    peerLinks: [["a", "b"] as [string, string]],
  };
  expect(teamRecipients(team, "lead", "request")).toEqual(["a", "b", "c"]);
  expect(teamRecipients(team, "a", "question")).toEqual(["lead", "b"]);
  expect(teamRecipients(team, "b", "result")).toEqual(["lead", "a"]);
  expect(teamRecipients(team, "a", "request")).toEqual([]);
  expect(teamRecipients(team, "c", "status")).toEqual(["lead"]);
  expect(teamRecipients(team, "other", "result")).toEqual([]);
});

it("rejects cycles and keeps delegation inside the direct reporting line", () => {
  const flat = {
    name: "News",
    members: ["chief", "editor", "writer", "artist"].map((botId) => ({ botId, role: botId })),
    peerLinks: [],
  };
  const group = changeTeamManager(flat, "writer", "editor");
  expect(teamRecipients(group, "chief", "request")).toEqual(["editor", "artist"]);
  expect(teamRecipients(group, "editor", "request")).toEqual(["writer"]);
  expect(teamRecipients(group, "writer", "result")).toEqual(["editor"]);
  expect(teamRecipients(group, "editor", "result")).toContain("chief");
  expect(teamManagers(group, "editor").map((m) => m.botId)).toEqual(["chief", "artist"]);
  expect(setTeamRole(group, "writer", "Reporter").members[2]?.managerId).toBe("editor");
  expect(BotTeamDefinitionSchema.safeParse(group).success).toBe(true);
  for (const [index, managerId] of [
    [0, "writer"],
    [1, "writer"],
    [1, "editor"],
    [1, "missing"],
  ] as const)
    expect(
      BotTeamDefinitionSchema.safeParse({
        ...group,
        members: group.members.map((m, i) => (i === index ? { ...m, managerId } : m)),
      }).success,
    ).toBe(false);
  expect(teamRecipients(setTeammate(group, "editor", false), "chief", "request")).toEqual([
    "writer",
    "artist",
  ]);
});
