import { pinnedWorkflow } from "@rakazo/adapters";
import type { Actor, BotTeam, TeamTicketInput } from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { allocateTicketNumber, readJsonColumn } from "@rakazo/db";
import { includePartners } from "./team-partners.js";
export type TeamStart = Pick<BotTeam, "id" | "version"> & {
  budgetCents?: number | null;
  sourceExecutionId?: string;
  partners?: Pick<BotTeam, "id" | "version">[];
  workflow?: { version: number; goal: string };
  ticket?: TeamTicketInput & { boardId: string };
};

export async function requireTeam(
  db: Pick<Prisma.TransactionClient, "botTeam">,
  actor: Actor,
  revision: Pick<TeamStart, "id" | "version">,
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
export function checkTeamConversation(team: TeamStart | undefined, active: readonly unknown[]) {
  if (team && active.length)
    throw new ClientError("CONFLICT", "The lead bot is busy. Try again when it finishes.");
}

export async function attachTeamRequest(
  tx: Prisma.TransactionClient,
  actor: Actor,
  revision: TeamStart,
  run: { id: string; botId: string },
) {
  // A concurrent edit or archive must not change the team between choosing the lead and pinning its roster.
  await tx.$queryRaw`SELECT id FROM bot_teams WHERE id=${revision.id} AND "spaceId"=${actor.spaceId} FOR SHARE`;
  const roster = await requireTeam(tx, actor, revision);
  const { definition, partners } = await includePartners(
    tx,
    actor.spaceId,
    revision.id,
    roster,
    revision.partners ?? [],
  );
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
  const flow = revision.workflow;
  const tasks = flow
    ? await pinnedWorkflow(tx, actor.spaceId, revision.id, definition, flow.version)
    : [];
  const execution = await tx.botTeamExecution.create({
    data: {
      teamId: revision.id,
      budgetCents: revision.budgetCents,
      ...(revision.sourceExecutionId || flow || partners.length
        ? {
            plan: {
              ...(partners.length ? { partners } : {}),
              ...(revision.sourceExecutionId
                ? { sourceExecutionId: revision.sourceExecutionId }
                : {}),
              ...(flow
                ? {
                    workflowVersion: flow.version,
                    ...(tasks.some((t) => t.useGoal) ? { goalInput: flow.goal } : {}),
                  }
                : {}),
              tasks,
              applied: [],
            },
          }
        : {}),
      version: revision.version,
      spaceId: actor.spaceId,
      userId: actor.userId,
      definition,
      steps: { create: { id: run.id } },
    },
    select: { id: true },
  });
  const ticket = revision.ticket;
  if (!ticket) return;
  const spaceId = actor.spaceId;
  const boardId = ticket.boardId;
  const data = { teamExecutionId: execution.id, status: "doing", completedAt: null };
  if ("id" in ticket) {
    // A concurrent reassignment or another request wins atomically. Never wake a second owner.
    const linked = await tx.ticket.updateMany({
      where: {
        id: ticket.id,
        spaceId,
        boardId,
        createdByUserId: actor.userId,
        archivedAt: null,
        assigneeBotId: null,
        teamExecutionId: null,
        status: "todo",
      },
      data,
    });
    if (!linked.count)
      throw new ClientError("CONFLICT", "Choose an unassigned ticket you created.");
  } else {
    const number = await allocateTicketNumber(tx, boardId);
    await tx.ticket.create({
      data: {
        boardId,
        spaceId,
        number,
        title: ticket.title,
        createdByUserId: actor.userId,
        ...data,
      },
    });
  }
}
