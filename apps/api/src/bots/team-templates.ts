import { checkWorkflowTools, pinnedWorkflow } from "@rakazo/adapters";
import type {
  Actor,
  BotTeamDefinition,
  SaveTemplate,
  TeamFlowDraft,
  UseTemplate,
} from "@rakazo/contracts";
import { BotTeamDefinitionSchema, TemplateRecord } from "@rakazo/contracts";
import { ClientError, instantiateTeam, teamTemplate } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { isSpaceOwner, readJsonColumn } from "@rakazo/db";

function record(row: Prisma.BotTeamTemplateGetPayload<object>) {
  return {
    id: row.id,
    ...readJsonColumn(
      TemplateRecord.omit({ id: true }),
      row.plan,
      { table: "bot_team_templates", column: "plan", id: row.id },
      "reject",
    ),
  };
}
export async function listTemplates(db: PrismaClient, actor: Actor) {
  return (
    await db.botTeamTemplate.findMany({
      where: { spaceId: actor.spaceId },
      orderBy: { createdAt: "desc" },
    })
  ).map(record);
}
export async function saveTemplate(db: PrismaClient, actor: Actor, input: SaveTemplate) {
  const { spaceId, userId } = actor;
  const { id, version, name, clientNonce, workflowVersion } = input;
  return db.$transaction(async (tx) => {
    const key = { spaceId, userId, clientNonce };
    const where = { spaceId_userId_clientNonce: key };
    const prior = await tx.botTeamTemplate.findUnique({ where });
    if (prior) return record(prior);
    await tx.$queryRaw`SELECT id FROM bot_teams WHERE id=${id} AND "spaceId"=${spaceId} FOR SHARE`;
    const row = await tx.botTeam.findFirst({ where: { spaceId, id, version, archivedAt: null } });
    if (!row) throw new ClientError("CONFLICT", "Reopen the team to review the latest version.");
    if (row.createdByUserId !== userId && !(await isSpaceOwner(tx, actor)))
      throw new ClientError("FORBIDDEN", "Only a team editor can make a template.");
    const definition = readJsonColumn(
      BotTeamDefinitionSchema,
      row.definition,
      { table: "bot_teams", column: "definition", id },
      "reject",
    );
    const workflow = workflowVersion
      ? { tasks: await pinnedWorkflow(tx, spaceId, id, definition, workflowVersion) }
      : undefined;
    const template = teamTemplate(definition, workflow);
    if (
      !template ||
      definition.members.some((m) =>
        [name, ...template.roles.map((r) => r.role)].some((text) => text.includes(m.botId)),
      )
    )
      throw new ClientError("BAD_REQUEST", "Check the role labels and workflow.");
    await tx.botTeamTemplate.createMany({
      data: [{ ...key, plan: { name, template } }],
      skipDuplicates: true,
    });
    return record(await tx.botTeamTemplate.findUniqueOrThrow({ where }));
  });
}
export async function templateTeam(tx: Prisma.TransactionClient, actor: Actor, input: UseTemplate) {
  const row = await tx.botTeamTemplate.findFirst({
    where: { id: input.templateId, spaceId: actor.spaceId },
  });
  if (!row) throw new ClientError("NOT_FOUND", "Template unavailable.");
  const team = instantiateTeam(record(row).template, input.name, input.botIds);
  if (!team) throw new ClientError("BAD_REQUEST", "Choose a different bot for each role.");
  await checkWorkflowTools(tx, actor.spaceId, team.definition, team.draft.tasks);
  return team;
}

export async function insertTeam(
  tx: Prisma.TransactionClient,
  actor: Actor,
  clientNonce: string,
  definition: BotTeamDefinition,
  draft?: TeamFlowDraft,
) {
  const key = { spaceId: actor.spaceId, createdByUserId: actor.userId, clientNonce };
  const { count } = await tx.botTeam.createMany({
    data: [{ ...key, definition }],
    skipDuplicates: true,
  });
  const row = await tx.botTeam.findUniqueOrThrow({
    where: { spaceId_createdByUserId_clientNonce: key },
  });
  if (count && draft?.tasks.length)
    await tx.botTeamFlow.create({
      data: {
        spaceId: actor.spaceId,
        userId: actor.userId,
        teamId: row.id,
        version: 0,
        revision: 1,
        plan: draft,
      },
    });
  return row;
}
