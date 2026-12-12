import type { TeamUsage } from "@rakazo/contracts";
import type { BotTeamCall, Prisma } from "../generated/prisma/client.js";

/** Count worker time, including concurrent work. User waits and time in the queue consume none. */
export async function teamProcessingMs(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  id: string,
) {
  const [row] = await tx.$queryRaw<{ ms: bigint }[]>`
    SELECT COALESCE(SUM(GREATEST(0,EXTRACT(epoch FROM (
      COALESCE(a."finishedAt",
        CASE WHEN r.status='running' AND r."leaseFence"=a.fence THEN LEAST(LOCALTIMESTAMP,r."leaseExpiresAt")
             ELSE COALESCE(r."completedAt",a."startedAt") END) - a."startedAt"
    ))*1000)),0)::bigint AS ms FROM attempts a
    JOIN runs r ON r.id=a."runId" JOIN bot_team_steps s ON s.id=r.id
    WHERE s."executionId"=${id}
  `;
  return Number(row?.ms ?? 0);
}

export function teamUsage(
  calls: Pick<BotTeamCall, "heldMicros" | "spentMicros" | "estimated" | "tokens">[],
): TeamUsage {
  let held = 0n,
    known = 0n,
    estimated = 0n,
    missing = 0,
    tokens = 0;
  for (const c of calls) {
    tokens += c.tokens ?? 0;
    if (c.spentMicros === null) {
      missing += 1;
      held += c.heldMicros ?? 0n;
    } else if (c.estimated) estimated += c.spentMicros;
    else known += c.spentMicros;
  }
  return {
    calls: calls.length,
    tokens,
    confirmedUsd: Number(known) / 1e6,
    estimatedUsd: Number(estimated) / 1e6,
    heldUsd: Number(held) / 1e6,
    missing,
  };
}
