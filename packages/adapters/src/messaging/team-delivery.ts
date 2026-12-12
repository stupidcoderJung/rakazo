import type { BotMessageIntent } from "@rakazo/contracts";
import { BotTeamDefinitionSchema, TEAM_ASSIGNMENT_LIMIT } from "@rakazo/contracts";
import { teamRecipients } from "@rakazo/core";
import { Prisma, readJsonColumn, readTeamPlan } from "@rakazo/db";

import { partnerAvailable } from "./team-partners.js";

type Execution = Prisma.BotTeamExecutionGetPayload<object>;
export type RunTeamStep = { execution: Execution } | null;

export function executionRoster(row: Execution) {
  return readJsonColumn(
    BotTeamDefinitionSchema,
    row.definition,
    { table: "bot_team_executions", column: "definition", id: row.id },
    "reject",
  );
}

export function recipientScope(
  execution: Execution | undefined,
  botId: string,
  intent: BotMessageIntent,
) {
  if (!execution) return {};
  return {
    id: {
      in: execution.stoppedAt ? [] : teamRecipients(executionRoster(execution), botId, intent),
    },
  };
}

/** Do not put names or descriptions of unrelated bots in the team prompt. */
export function visibleTeammates(
  db: Prisma.TransactionClient,
  run: { spaceId: string; botId: string; teamStep?: RunTeamStep },
  limit: number,
) {
  return db.bot.findMany({
    where: {
      spaceId: run.spaceId,
      archivedAt: null,
      id: { not: run.botId },
      ...recipientScope(run.teamStep?.execution, run.botId, "question"),
      thread: { isNot: null },
    },
    select: { id: true, name: true, description: true },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
}

/** Recheck current availability and atomically charge the shared limit before delivering. */
export async function claimTeamDelivery(
  tx: Prisma.TransactionClient,
  execution: Execution,
  run: { id: string; spaceId: string; userId: string; botId: string },
  target: string,
  intent: BotMessageIntent,
) {
  const team = executionRoster(execution);
  if (!teamRecipients(team, run.botId, intent).includes(target))
    return "This team does not allow that delivery.";
  const ids = [...new Set([run.botId, target, team.members[0]!.botId])];
  // Hold membership and bot availability through delivery, including replies from a worker
  // finalizing a turn after a concurrent membership change.
  const members = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM space_members WHERE "spaceId"=${run.spaceId} AND "userId"=${run.userId} FOR SHARE`;
  if (!members.length) return "The requester no longer has access to this space.";
  const active = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM bots WHERE "spaceId"=${run.spaceId} AND "archivedAt" IS NULL AND id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`;
  if (active.length !== ids.length) return "A participant or team lead is no longer available.";
  await tx.$queryRaw`SELECT id FROM bot_team_executions WHERE id=${execution.id} AND "spaceId"=${run.spaceId} AND "userId"=${run.userId} FOR UPDATE`;
  const current = await tx.botTeamExecution.findUniqueOrThrow({
    where: { id: execution.id },
    select: { id: true, plan: true, pausedAt: true },
  });
  const plan = readTeamPlan(current);
  for (const partner of plan.partners ?? []) {
    if (
      (partner.memberIds.includes(run.botId) || partner.memberIds.includes(target)) &&
      !(await partnerAvailable(tx, run.spaceId, partner))
    )
      return "The collaborating team changed or was archived.";
  }
  const task = plan.tasks.find((t) => t.attempts.some((a) => a.runId === run.id));
  if (
    plan.confirmedAt ||
    (task &&
      (task.stopped ||
        task.skipped ||
        task.replacementPending ||
        task.attempts.at(-1)?.runId !== run.id))
  )
    return "The task ended or was replaced.";
  const charge = intent === "request";
  if (charge && current.pausedAt) return "The team request is paused.";
  const claimed = await tx.botTeamExecution.updateMany({
    where: {
      id: execution.id,
      spaceId: run.spaceId,
      userId: run.userId,
      stoppedAt: null,
      ...(charge ? { deliveries: { lt: TEAM_ASSIGNMENT_LIMIT } } : {}),
    },
    data: { deliveries: { increment: charge ? 1 : 0 } },
  });
  if (!claimed.count) return "The team request has stopped or reached its delegation limit.";
}
