import type {
  Actor,
  ArchiveBotTeamInput,
  BotTeam,
  BotTeamDefinition,
  UpdateBotTeamInput,
} from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { isSpaceOwner, readJsonColumn } from "@rakazo/db";
import type { RouterContext } from "./context.js";

type TeamRow = Prisma.BotTeamGetPayload<object>;

function teamDto(row: TeamRow, actor: Actor, owner: boolean): BotTeam {
  return {
    id: row.id,
    version: row.version,
    archived: row.archivedAt !== null,
    canEdit: owner || row.createdByUserId === actor.userId,
    definition: readJsonColumn(
      BotTeamDefinitionSchema,
      row.definition,
      { table: "bot_teams", column: "definition", id: row.id },
      "reject",
    ),
  };
}

async function checkRoster(
  tx: Prisma.TransactionClient,
  spaceId: string,
  definition: BotTeamDefinition,
) {
  const ids = definition.members.map((m) => m.botId);
  const count = await tx.bot.count({ where: { id: { in: ids }, spaceId, archivedAt: null } });
  if (count !== ids.length)
    throw new ClientError("BAD_REQUEST", "Choose active bots from this space.");
}

export function botTeamsRoutes({ deps, botTeamsEnabled }: RouterContext) {
  const api = botTeamsEnabled.botTeams;
  const db = deps.prisma;
  function edit(actor: Actor, input: UpdateBotTeamInput | ArchiveBotTeamInput) {
    return db.$transaction(async (tx) => {
      const where = { id: input.id, spaceId: actor.spaceId };
      const row = await tx.botTeam.findFirst({ where });
      if (!row) throw new ClientError("NOT_FOUND", "Team not found.");
      const current = teamDto(row, actor, await isSpaceOwner(tx, actor));
      if (!current.canEdit)
        throw new ClientError(
          "FORBIDDEN",
          "Only the team creator or a space owner can change this team.",
        );
      if ("definition" in input || !input.archived) {
        await checkRoster(
          tx,
          actor.spaceId,
          "definition" in input ? input.definition : current.definition,
        );
      }
      const [saved] = await tx.botTeam.updateManyAndReturn({
        where: { ...where, version: input.version },
        data: {
          version: { increment: 1 },
          ...("definition" in input
            ? { definition: input.definition }
            : { archivedAt: input.archived ? new Date() : null }),
        },
      });
      if (!saved)
        throw new ClientError(
          "CONFLICT",
          "This team changed. Reopen it to see the latest version.",
        );
      return teamDto(saved, actor, true);
    });
  }
  return {
    botTeams: {
      list: api.list.handler(async ({ context: { actor } }) => {
        const [owner, rows] = await Promise.all([
          isSpaceOwner(db, actor),
          db.botTeam.findMany({
            where: { spaceId: actor.spaceId },
            orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          }),
        ]);
        return rows.map((row) => teamDto(row, actor, owner));
      }),
      create: api.create.handler(({ context: { actor }, input }) =>
        db.$transaction(async (tx) => {
          const key = {
            spaceId: actor.spaceId,
            createdByUserId: actor.userId,
            clientNonce: input.clientNonce,
          };
          await checkRoster(tx, actor.spaceId, input.definition);
          await tx.botTeam.createMany({
            data: [{ ...key, definition: input.definition }],
            skipDuplicates: true,
          });
          const row = await tx.botTeam.findUniqueOrThrow({
            where: { spaceId_createdByUserId_clientNonce: key },
          });
          return teamDto(row, actor, true);
        }),
      ),
      update: api.update.handler(({ context, input }) => edit(context.actor, input)),
      archive: api.archive.handler(({ context, input }) => edit(context.actor, input)),
    },
  };
}
