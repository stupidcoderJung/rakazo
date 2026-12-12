import type { TeamSchedule } from "@rakazo/contracts";
import { BotTeamDefinitionSchema, TeamSchedule as schedule } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES, ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";
import { z } from "zod";
import { pinnedWorkflow } from "./team-workflow.js";

const binding = schedule.extend({ ownerId: z.string() });
export function readTeamSchedule(value: unknown, ownerId: string) {
  const result = binding.safeParse(value);
  if (!result.success || result.data.ownerId !== ownerId) return null;
  const { ownerId: _owner, ...link } = result.data;
  return link;
}

type Target = {
  id: string;
  botId: string;
  spaceId: string;
  userId: string;
  threadId: string | null;
  computerPromptHash: string | null;
  memberUserId: string | null;
  crons: string[];
  watch: unknown;
};
export async function validateSchedule(
  tx: Prisma.TransactionClient,
  routine: Target,
  link: TeamSchedule,
) {
  const { spaceId, userId, botId } = routine;
  if (
    routine.computerPromptHash ||
    (!routine.crons.length && !routine.watch) ||
    (routine.memberUserId && routine.memberUserId !== userId)
  )
    throw new ClientError(
      "BAD_REQUEST",
      "Choose a scheduled routine or change event without a personal computer.",
    );
  if (routine.threadId) {
    const thread = await tx.thread.findFirst({
      where: {
        id: routine.threadId,
        spaceId,
        groupId: null,
        OR: [
          { botId, memberUserId: null },
          { memberBotId: botId, memberUserId: userId },
        ],
      },
      select: { id: true },
    });
    if (!thread) throw new ClientError("BAD_REQUEST", "Choose a routine in the lead’s chat.");
  }
  await tx.$queryRaw`SELECT id FROM bot_teams WHERE id=${link.teamId} AND "spaceId"=${spaceId} FOR SHARE`;
  const team = await tx.botTeam.findFirst({
    where: { id: link.teamId, spaceId, version: link.teamVersion, archivedAt: null },
  });
  if (!team) throw new ClientError("CONFLICT", "Review the current team before scheduling.");
  const definition = readJsonColumn(
    BotTeamDefinitionSchema,
    team.definition,
    { table: "bot_teams", column: "definition", id: team.id },
    "reject",
  );
  const bots = await tx.bot.count({
    where: { spaceId, archivedAt: null, id: { in: definition.members.map((m) => m.botId) } },
  });
  if (definition.members[0]?.botId !== botId || bots !== definition.members.length)
    throw new ClientError("BAD_REQUEST", "Check the lead and assigned bots.");
  const tasks = await pinnedWorkflow(tx, spaceId, team.id, definition, link.workflowVersion);
  return { tasks, definition };
}

/** The caller holds the routine row lock. A broken link must never fall back to an unrestricted solo run. */
export async function scheduledTeam(
  tx: Prisma.TransactionClient,
  routine: Target & { teamSchedule: unknown },
  prompt: string,
  enabledForDeployment = false,
) {
  const { id, spaceId, userId } = routine;
  const link = readTeamSchedule(routine.teamSchedule, userId);
  if (!link) return null;
  const member = await tx.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId, userId } },
    select: { id: true },
  });
  const enabled = await tx.user.findFirst({
    where: { id: userId, labs: { has: "bot_teams" } },
    select: { id: true },
  });
  if (!member || (!enabled && !enabledForDeployment)) return null;
  if (!link.parallel) {
    const overlap = await tx.botTeamExecution.findFirst({
      where: {
        spaceId,
        userId,
        stoppedAt: null,
        steps: { some: { parentRunId: null, run: { routineId: id } } },
        OR: [
          { needsDecision: true },
          { pausedAt: { not: null } },
          { steps: { some: { run: { status: { in: [...ACTIVE_RUN_STATUSES] } } } } },
        ],
      },
      select: { id: true },
    });
    if (overlap) return null;
  }
  try {
    const { definition, tasks } = await validateSchedule(tx, routine, link);
    return {
      teamId: link.teamId,
      version: link.teamVersion,
      userId,
      spaceId,
      definition,
      plan: {
        tasks,
        applied: [],
        workflowVersion: link.workflowVersion,
        ...(tasks.some((t) => t.useGoal) ? { goalInput: prompt } : {}),
      },
    };
  } catch (error) {
    if (error instanceof ClientError) return null;
    throw error;
  }
}
