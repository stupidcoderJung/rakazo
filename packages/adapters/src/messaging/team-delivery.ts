import type { BotMessageIntent } from "@rakazo/contracts";
import { BotTeamDefinitionSchema, TEAM_ASSIGNMENT_LIMIT } from "@rakazo/contracts";
import { teamRecipients } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";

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

/** Recheck current availability and atomically charge the shared limit before delivering. */
export async function claimTeamDelivery(
  tx: Prisma.TransactionClient,
  execution: Execution,
  run: { spaceId: string; userId: string; botId: string },
  target: string,
  intent: BotMessageIntent,
) {
  const team = executionRoster(execution);
  if (!teamRecipients(team, run.botId, intent).includes(target))
    return "This team does not allow that delivery.";
  const ids = [...new Set([run.botId, target, team.members[0]!.botId])];
  const active = await tx.bot.count({
    where: { spaceId: run.spaceId, id: { in: ids }, archivedAt: null },
  });
  if (active !== ids.length) return "A participant or team lead is no longer available.";
  const charge = intent === "request";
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
