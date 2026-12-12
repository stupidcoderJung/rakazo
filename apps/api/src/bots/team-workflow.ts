import { readWorkflow, validateWorkflow } from "@rakazo/adapters";
import type { Actor, TeamFlowSave, TeamFlowState } from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { isSpaceOwner, readJsonColumn, withTransactionRetry } from "@rakazo/db";

const unavailable = () => new ClientError("NOT_FOUND", "Workflow unavailable.");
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
    draft: draft ? readWorkflow(draft) : undefined,
    published: published ? readWorkflow(published) : undefined,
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
        await validateWorkflow(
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
