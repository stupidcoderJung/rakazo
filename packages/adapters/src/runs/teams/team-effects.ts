import { disabledBuiltinToolSet } from "@rakazo/contracts";
import { stableJsonValue, toolEffectIdempotencyKey } from "@rakazo/core/node/approval-effect-key";
import type { PrismaClient, Run } from "@rakazo/db";
import { readTeamPlan } from "@rakazo/db";
import type { RunTeamStep } from "../../messaging/team-delivery.js";

import { partnerAvailable, partnerFor } from "../../messaging/team-partners.js";

type Scope = Pick<Run, "spaceId" | "userId" | "threadId" | "botId" | "id"> & {
  teamStep?: RunTeamStep;
};

/** A team turn can outlive its requester's membership or its bot's tool grant. */
export async function teamToolAllowed(
  db: PrismaClient,
  run: Scope,
  name: string,
  workerId: string,
  fence: number,
) {
  if (!run.teamStep) return true;
  const { spaceId, userId, botId, id, threadId } = run;
  const partner = partnerFor(run.teamStep, botId);
  if (partner && !(await partnerAvailable(db, spaceId, partner))) return false;
  const current = await db.run.findFirst({
    where: {
      id,
      spaceId,
      userId,
      botId,
      threadId,
      status: "running",
      leaseOwner: workerId,
      leaseFence: fence,
      leaseExpiresAt: { gt: new Date() },
      space: { memberships: { some: { userId } } },
      bot: { spaceId, archivedAt: null },
      thread: { spaceId, OR: [{ memberUserId: null }, { memberUserId: userId }] },
      teamStep: {
        executionId: run.teamStep.execution.id,
        execution: { spaceId, userId, stoppedAt: null },
      },
    },
    select: { bot: { select: { disabledBuiltinTools: true } } },
  });
  return !!current && !disabledBuiltinToolSet(current.bot.disabledBuiltinTools).has(name);
}

/** Reuse a receipt only for the same operation on the same resource. Do not transfer
 * approval, credentials or raw tool responses between different runs. */
export async function priorTeamAction(
  db: PrismaClient,
  run: Scope,
  kind: string,
  args: Record<string, unknown>,
  request: unknown,
  occurrence: number,
) {
  const execution = run.teamStep?.execution;
  if (!execution || kind === "message_bot" || kind === "request_secret" || kind === "connect_app")
    return;
  const unresolved = await db.externalEffect.findFirst({
    where: {
      spaceId: run.spaceId,
      runId: run.id,
      kind,
      status: { in: ["uncertain", "executing"] },
      // Leave an identical dispatch to the existing provider-specific reconciliation path.
      idempotencyKey: { not: toolEffectIdempotencyKey(run.id, kind, args, occurrence) },
    },
    select: { id: true },
  });
  if (unresolved) return "unknown";
  const task = readTeamPlan(execution).tasks.find((t) => t.attempts.at(-1)?.runId === run.id);
  if (!task || task.botId !== run.botId || task.attempts.length < 2) return;
  const prior = task.attempts.slice(0, -1).map((a) => a.runId);
  const { spaceId, userId, threadId, botId } = run;
  const effects = await db.externalEffect.findMany({
    where: {
      spaceId,
      kind,
      runId: { in: prior },
      run: { spaceId, userId, threadId, botId, teamStep: { executionId: execution.id } },
      status: {
        in: [
          "completed",
          "media_completed",
          "uncertain",
          "executing",
          "media_pending",
          "media_submitting",
          "media_polling",
        ],
      },
    },
    select: { runId: true, request: true, status: true, idempotencyKey: true },
  });
  if (!effects.length) return;
  if (effects.some((e) => e.status !== "completed" && e.status !== "media_completed"))
    return "unknown";
  const same = effects.find(
    (e) =>
      e.idempotencyKey === toolEffectIdempotencyKey(e.runId, kind, args, occurrence) &&
      stableJsonValue(e.request) === stableJsonValue(request),
  );
  return same ? "completed" : "changed";
}
