import { oc } from "@orpc/contract";
import * as z from "zod";
import { hasNoNulByte, Id, NO_NUL_MESSAGE } from "../ids.js";

export const TEAM_NAME_LIMIT = 100;
export const TEAM_ROLE_LIMIT = 300;
const member = z.object({
  botId: Id,
  role: z.string().trim().max(TEAM_ROLE_LIMIT).refine(hasNoNulByte, NO_NUL_MESSAGE),
});

/** The first member leads. The team can change roles without editing bot instructions. */
export const BotTeamDefinitionSchema = z
  .object({
    name: z.string().trim().min(1).max(TEAM_NAME_LIMIT).refine(hasNoNulByte, NO_NUL_MESSAGE),
    members: z.array(member).min(2).max(100),
    peerLinks: z.array(z.tuple([Id, Id])).max(4950),
  })
  .superRefine(({ members, peerLinks }, ctx) => {
    const ids = new Set(members.map((m) => m.botId));
    if (ids.size !== members.length)
      ctx.addIssue({ code: "custom", path: ["members"], message: "Choose each bot only once." });
    ids.delete(members[0]?.botId ?? "");
    const seen = new Set<string>();
    for (const [a, b] of peerLinks) {
      const key = JSON.stringify([a, b].sort());
      if (!ids.has(a) || !ids.has(b) || a === b || seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["peerLinks"],
          message: "Choose a unique pair of teammates.",
        });
        return;
      }
      seen.add(key);
    }
  });
export type BotTeamDefinition = z.infer<typeof BotTeamDefinitionSchema>;
const revision = z.object({ id: Id, version: z.number().int().positive() });
const BotTeamSchema = revision.extend({
  definition: BotTeamDefinitionSchema,
  archived: z.boolean(),
  canEdit: z.boolean(),
});
export type BotTeam = z.infer<typeof BotTeamSchema>;
const CreateBotTeamInput = z.object({
  clientNonce: z.string().min(1).max(200).refine(hasNoNulByte, NO_NUL_MESSAGE),
  definition: BotTeamDefinitionSchema,
});
export const UpdateBotTeamInput = revision.extend({ definition: BotTeamDefinitionSchema });
export const ArchiveBotTeamInput = revision.extend({ archived: z.boolean() });

export type UpdateBotTeamInput = z.infer<typeof UpdateBotTeamInput>;
export type ArchiveBotTeamInput = z.infer<typeof ArchiveBotTeamInput>;

export const botTeamsRpc = {
  list: oc.output(z.array(BotTeamSchema)),
  create: oc.input(CreateBotTeamInput).output(BotTeamSchema),
  update: oc.input(UpdateBotTeamInput).output(BotTeamSchema),
  archive: oc.input(ArchiveBotTeamInput).output(BotTeamSchema),
};
