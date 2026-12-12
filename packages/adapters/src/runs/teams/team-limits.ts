import type { AgentUsage, ModelCallObserver } from "@rakazo/adapter-kit";
import type { TeamLimitReason, TeamPartner } from "@rakazo/contracts";
import { TEAM_CALL_LIMIT, TEAM_PROCESSING_MS } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  THREAD_LOCK_TRANSACTION_OPTIONS,
  teamProcessingMs,
  withTransactionRetry,
} from "@rakazo/db";
import { partnerAvailable } from "../../messaging/team-partners.js";

type Scope = {
  partner?: TeamPartner;
  executionId: string;
  spaceId: string;
  userId: string;
  runId: string;
  workerId: string;
  fence: number;
};

function micros(usd: number | null | undefined) {
  if (usd == null || usd < 0 || !Number.isSafeInteger(Math.ceil(usd * 1e6))) return null;
  return BigInt(Math.ceil(usd * 1e6));
}

/** A request lock covers the local reservation only. Neither billing nor the provider holds it. */
async function reserve(db: PrismaClient, scope: Scope, heldMicros: bigint | null) {
  const { spaceId, userId, executionId: id, runId, workerId, fence } = scope;
  return withTransactionRetry(() =>
    db.$transaction(async (tx) => {
      const [execution] = await tx.$queryRaw<
        { budgetCents: number | null; pausedAt: Date | null }[]
      >`
      SELECT "budgetCents","pausedAt" FROM bot_team_executions
      WHERE id=${id} AND "spaceId"=${spaceId} AND "userId"=${userId} AND "stoppedAt" IS NULL FOR UPDATE`;
      if (!execution) throw new Error("The team request ended.");
      const valid = await tx.run.findFirst({
        where: {
          id: runId,
          spaceId,
          userId,
          status: "running",
          leaseOwner: workerId,
          leaseFence: fence,
          leaseExpiresAt: { gt: new Date() },
          bot: { archivedAt: null },
          teamStep: { executionId: id },
        },
        select: { id: true, teamStep: { select: { pausedAt: true } } },
      });
      const member = await tx.spaceMember.findUnique({
        where: { spaceId_userId: { spaceId, userId } },
        select: { id: true },
      });
      if (scope.partner && !(await partnerAvailable(tx, spaceId, scope.partner)))
        throw new Error("The collaborating team changed or was archived.");
      if (!valid || !member) throw new Error("The team turn is no longer authorized.");
      if (execution.pausedAt || valid.teamStep?.pausedAt) return { held: true } as const;
      const calls = await tx.botTeamCall.findMany({
        where: { executionId: id },
        select: { spentMicros: true, heldMicros: true },
      });
      let limitReason: TeamLimitReason | undefined;
      if (calls.length >= TEAM_CALL_LIMIT) limitReason = "calls";
      else if ((await teamProcessingMs(tx, id)) >= TEAM_PROCESSING_MS) limitReason = "time";
      else if (execution.budgetCents != null) {
        if (
          heldMicros === null ||
          calls.some((c) => c.spentMicros === null && c.heldMicros === null)
        )
          limitReason = "pricing";
        else {
          const total = calls.reduce(
            (sum, c) => sum + (c.spentMicros ?? c.heldMicros ?? 0n),
            heldMicros,
          );
          if (total > BigInt(execution.budgetCents) * 10000n) limitReason = "budget";
        }
      }
      if (limitReason) {
        await tx.botTeamExecution.update({
          where: { id },
          data: { pausedAt: new Date(), limitReason },
          select: { id: true },
        });
        return { held: true, limitReason } as const;
      }
      return tx.botTeamCall.create({
        data: { executionId: id, runId, heldMicros },
        select: { id: true },
      });
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
}

async function receipt(db: PrismaClient, scope: Scope, id: string, usage: AgentUsage | null) {
  const where = { id, executionId: scope.executionId, runId: scope.runId, settledAt: null };
  if (!usage || usage.usageSource === "not-started") {
    await db.botTeamCall.deleteMany({ where });
    return;
  }
  const spentMicros = micros(usage.costUsd);
  const tokens =
    usage.totalTokens ??
    (usage.inputTokens ?? 0) +
      (usage.outputTokens ?? 0) +
      (usage.cacheReadTokens ?? 0) +
      (usage.cacheWriteTokens ?? 0);
  const known =
    usage.costSource === "provider-reported" ||
    usage.costSource === "free-endpoint" ||
    usage.costSource === "provider-rejection";
  await db.botTeamCall.updateMany({
    where,
    data: { tokens, spentMicros, estimated: !known, settledAt: new Date() },
  });
}

/** Wrap the existing observer even on fallback and retry. A lost receipt keeps its entire hold. */
export function teamCallGuard(db: PrismaClient, scope: Scope) {
  let paused = false;
  let reason: TeamLimitReason | undefined;
  function wrap(billing?: ModelCallObserver): ModelCallObserver {
    const reservations = new Map<string, string>();
    return {
      async beforeCall(call) {
        if (paused) throw new Error("Team request on hold.");
        const maximum = billing?.maximumCharge ? billing.maximumCharge(call) : call.maxCostUsd;
        const record = await reserve(db, scope, micros(maximum));
        if ("held" in record) {
          paused = true;
          reason = record.limitReason;
          throw new Error("Team request on hold.");
        }
        try {
          if (billing) reservations.set(record.id, await billing.beforeCall(call));
          return record.id;
        } catch (error) {
          await receipt(db, scope, record.id, null);
          throw error;
        }
      },
      async onRequestId(id, providerRequestId) {
        const inner = reservations.get(id);
        if (inner !== undefined) await billing?.onRequestId?.(inner, providerRequestId);
      },
      async afterCall(id, usage) {
        const inner = reservations.get(id);
        if (billing && inner === undefined)
          throw new Error("No billing reservation for this call.");
        const priced =
          billing && inner !== undefined ? await billing.afterCall(inner, usage) : undefined;
        await receipt(db, scope, id, usage === null ? null : (priced ?? usage));
        reservations.delete(id);
        return priced ?? undefined;
      },
    };
  }
  return {
    wrap,
    get paused() {
      return paused;
    },
    get reason() {
      return reason;
    },
  };
}
