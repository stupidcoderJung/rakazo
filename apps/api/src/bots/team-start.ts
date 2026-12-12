import type { Actor, BotTeam } from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";

type Revision = Pick<BotTeam, "id" | "version"> & {
  budgetCents?: number | null;
  sourceExecutionId?: string;
};

export async function requireTeam(
  db: Pick<Prisma.TransactionClient, "botTeam">,
  actor: Actor,
  revision: Revision,
) {
  const row = await db.botTeam.findFirst({
    where: { id: revision.id, spaceId: actor.spaceId, archivedAt: null },
  });
  if (!row) throw new ClientError("NOT_FOUND", "Team not found.");
  if (row.version !== revision.version)
    throw new ClientError("CONFLICT", "This team changed. Review its members before starting.");
  return readJsonColumn(
    BotTeamDefinitionSchema,
    row.definition,
    { table: "bot_teams", column: "definition", id: row.id },
    "reject",
  );
}

/** A team request must own a new run. Steering would silently reuse the wrong credentials or scope. */
export function checkTeamConversation(team: Revision | undefined, active: readonly unknown[]) {
  if (team && active.length)
    throw new ClientError("CONFLICT", "The lead bot is busy. Try again when it finishes.");
}

export async function attachTeamRequest(
  tx: Prisma.TransactionClient,
  actor: Actor,
  revision: Revision,
  run: { id: string; botId: string },
) {
  // A concurrent edit or archive must not change the team between choosing the lead and pinning its roster.
  await tx.$queryRaw`SELECT id FROM bot_teams WHERE id=${revision.id} AND "spaceId"=${actor.spaceId} FOR SHARE`;
  const definition = await requireTeam(tx, actor, revision);
  const active = await tx.bot.count({
    where: {
      spaceId: actor.spaceId,
      archivedAt: null,
      id: { in: definition.members.map((m) => m.botId) },
    },
  });
  if (definition.members[0]?.botId !== run.botId || active !== definition.members.length)
    throw new ClientError("CONFLICT", "Replace unavailable bots before starting.");
  if (revision.sourceExecutionId) {
    const original = await tx.botTeamExecution.findFirst({
      where: {
        id: revision.sourceExecutionId,
        spaceId: actor.spaceId,
        userId: actor.userId,
        teamId: revision.id,
        steps: {
          some: {
            parentRunId: null,
            run: {
              userId: actor.userId,
              spaceId: actor.spaceId,
              sourceMessageId: { not: null },
              thread: {
                spaceId: actor.spaceId,
                OR: [{ memberUserId: actor.userId }, { memberUserId: null }],
              },
            },
          },
        },
      },
      select: { id: true },
    });
    if (!original) throw new ClientError("NOT_FOUND", "Original request not found.");
  }
  await tx.botTeamExecution.create({
    data: {
      teamId: revision.id,
      budgetCents: revision.budgetCents,
      ...(revision.sourceExecutionId
        ? { plan: { sourceExecutionId: revision.sourceExecutionId, tasks: [], applied: [] } }
        : {}),
      version: revision.version,
      spaceId: actor.spaceId,
      userId: actor.userId,
      definition,
      steps: { create: { id: run.id } },
    },
  });
}
