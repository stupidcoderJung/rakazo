import type { Actor, BotTeamDefinition, TeamFlowSave, TeamFlowState } from "@rakazo/contracts";
import { BotTeamDefinitionSchema, disabledBuiltinToolSet, TeamFlowDraft } from "@rakazo/contracts";
import { ClientError, checkTeamFlow } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { isSpaceOwner, readJsonColumn, withTransactionRetry } from "@rakazo/db";

type Stored = { id: string; plan: unknown };
function flow(row: Stored) {
  return readJsonColumn(
    TeamFlowDraft,
    row.plan,
    { table: "bot_team_flows", column: "plan", id: row.id },
    "reject",
  );
}
const unavailable = () => new ClientError("NOT_FOUND", "Workflow unavailable.");

async function validate(
  tx: Prisma.TransactionClient,
  spaceId: string,
  definition: BotTeamDefinition,
  draft: TeamFlowDraft,
) {
  const checked = checkTeamFlow(draft, definition);
  if (!checked.tasks)
    throw new ClientError("BAD_REQUEST", [checked.key, checked.error].filter(Boolean).join(" "));
  const bots = await tx.bot.findMany({
    where: { spaceId, archivedAt: null, id: { in: definition.members.map((m) => m.botId) } },
    select: { id: true, disabledBuiltinTools: true },
  });
  const lead = bots.find((b) => b.id === definition.members[0]?.botId);
  if (!lead || disabledBuiltinToolSet(lead.disabledBuiltinTools).has("message_bot"))
    throw new ClientError("BAD_REQUEST", "The lead cannot delegate.");
  for (const task of checked.tasks) {
    const bot = bots.find((b) => b.id === task.botId);
    if (
      !bot ||
      task.requiredTools.some((t) => disabledBuiltinToolSet(bot.disabledBuiltinTools).has(t))
    )
      throw new ClientError("BAD_REQUEST", `Check the assignee and tools for ${task.key}.`);
  }
  return checked.tasks;
}

export async function pinnedWorkflow(
  tx: Prisma.TransactionClient,
  spaceId: string,
  teamId: string,
  definition: BotTeamDefinition,
  version: number,
) {
  const row = await tx.botTeamFlow.findFirst({ where: { spaceId, teamId, version } });
  if (!row || version < 1) throw unavailable();
  return validate(tx, spaceId, definition, flow(row));
}

export async function teamWorkflow(
  db: PrismaClient,
  actor: Actor,
  teamId: string,
  version?: number,
): Promise<TeamFlowState> {
  const spaceId = actor.spaceId;
  const team = await db.botTeam.findFirst({
    where: { spaceId, id: teamId },
    select: { createdByUserId: true },
  });
  if (!team) throw unavailable();
  const canEdit = team.createdByUserId === actor.userId || (await isSpaceOwner(db, actor));
  const rows = await db.botTeamFlow.findMany({
    where: { spaceId, teamId, version: { gt: 0 } },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const versions = rows.map((r) => r.version);
  const selected = version ?? versions[0];
  const draft = canEdit
    ? await db.botTeamFlow.findFirst({ where: { spaceId, teamId, version: 0 } })
    : null;
  const published = selected
    ? await db.botTeamFlow.findFirst({ where: { spaceId, teamId, version: selected } })
    : null;
  if (version && !published) throw unavailable();
  return {
    versions,
    revision: draft?.revision ?? 0,
    draft: draft ? flow(draft) : undefined,
    published: published ? flow(published) : undefined,
  };
}

export async function saveTeamWorkflow(db: PrismaClient, actor: Actor, input: TeamFlowSave) {
  const { teamId } = input;
  const { spaceId, userId } = actor;
  return withTransactionRetry(() =>
    db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM bot_teams WHERE id=${teamId} AND "spaceId"=${spaceId} FOR UPDATE`;
      const team = await tx.botTeam.findFirst({ where: { spaceId, id: teamId, archivedAt: null } });
      if (!team) throw unavailable();
      if (team.createdByUserId !== userId && !(await isSpaceOwner(tx, actor)))
        throw new ClientError("FORBIDDEN", "Only a team editor may save workflows.");
      const draft = await tx.botTeamFlow.findFirst({ where: { spaceId, teamId, version: 0 } });
      if ((draft?.revision ?? 0) !== input.revision)
        throw new ClientError("CONFLICT", "Reopen the workflow to review the latest edits.");
      if (input.publish)
        await validate(
          tx,
          spaceId,
          readJsonColumn(
            BotTeamDefinitionSchema,
            team.definition,
            { table: "bot_teams", column: "definition", id: teamId },
            "reject",
          ),
          input.draft,
        );
      const revision = input.revision + 1;
      const data = { spaceId, teamId, userId, revision, plan: input.draft };
      if (draft)
        await tx.botTeamFlow.update({
          where: { id: draft.id },
          data: { revision, plan: input.draft },
        });
      else await tx.botTeamFlow.create({ data: { ...data, version: 0 } });
      if (!input.publish) return { revision };
      const latest = await tx.botTeamFlow.findFirst({
        where: { spaceId, teamId },
        orderBy: { version: "desc" },
        select: { version: true },
      });
      const version = (latest?.version ?? 0) + 1;
      await tx.botTeamFlow.create({ data: { ...data, version } });
      return { revision, version };
    }),
  );
}
