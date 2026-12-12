import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { expect, it } from "vitest";
import {
  hasPeerLink,
  newTeamDefinition,
  setPeerLink,
  setTeamLead,
  setTeammate,
  setTeamRole,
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
