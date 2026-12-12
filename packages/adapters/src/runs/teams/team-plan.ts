import type { TeamPlan, TeamPlanChange, TeamPlanTask } from "@rakazo/contracts";
import {
  disabledBuiltinToolSet,
  isBuiltinToolName,
  TEAM_ASSIGNMENT_LIMIT,
} from "@rakazo/contracts";
import { ClientError, changeTeamPlan } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  assertRunCanWriteHistory,
  readTeamPlan,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { messageBot } from "../../messaging/bot-messages.js";
import { executionRoster } from "../../messaging/team-delivery.js";
import { runLeaseFor } from "../assembly/run-messages.js";
import { assignmentText } from "./team-plan.prompt.js";

type Run = Parameters<typeof messageBot>[1];
type Dependencies = Parameters<typeof messageBot>[0];

export async function completedResults(
  tx: Prisma.TransactionClient,
  id: string,
  lead: Run,
  tasks: TeamPlanTask[],
  approvals?: Map<string, boolean>,
) {
  const seen = new Set<string>();
  const latest = tasks.flatMap((t) => t.attempts.slice(-1).map((a) => a.runId));
  const results = new Map<string, string>();
  if (!latest.length) return results;
  const runs = await tx.run.findMany({
    where: {
      id: { in: latest },
      status: "completed",
      effects: { none: { status: { in: ["uncertain", "executing"] } } },
      spaceId: lead.spaceId,
      userId: lead.userId,
      teamStep: { executionId: id },
    },
    select: { id: true, threadId: true },
  });
  const threads = new Map(runs.map((r) => [r.id, r.threadId]));
  const messages = await tx.message.findMany({
    where: { runId: { in: [...threads.keys()] }, role: "bot" },
    select: { id: true, runId: true, threadId: true, blocks: true },
    orderBy: { seq: "asc" },
  });
  for (const message of messages) {
    if (!message.runId || threads.get(message.runId) !== message.threadId) continue;
    for (const block of storedMessageBlocks(message)) {
      // Only an unambiguous, answered approval on this attempt can select a path.
      // This never authorizes another action or shares the approval contents.
      if (approvals && block.kind === "ask" && block.approvalEffectId) {
        if (seen.has(message.runId)) approvals.delete(message.runId);
        else if (block.status === "answered" && !block.expired && !block.dismissed) {
          if (block.answer === "allow" || block.answer === "always")
            approvals.set(message.runId, true);
          if (block.answer === "deny") approvals.set(message.runId, false);
        }
        seen.add(message.runId);
      }
      if (
        block.kind === "bot_message_sent" &&
        block.toBotId === lead.botId &&
        block.intent === "result"
      )
        results.set(message.runId, block.text);
    }
  }
  return results;
}

async function validateAssignees(
  tx: Prisma.TransactionClient,
  spaceId: string,
  tasks: TeamPlanTask[],
) {
  const bots = await tx.bot.findMany({
    where: { spaceId, archivedAt: null, id: { in: tasks.map((t) => t.botId) } },
    select: { id: true, disabledBuiltinTools: true },
  });
  for (const task of tasks) {
    const bot = bots.find((b) => b.id === task.botId);
    if (!bot) throw new ClientError("BAD_REQUEST", `Choose an available teammate for ${task.key}.`);
    const disabled = disabledBuiltinToolSet(bot.disabledBuiltinTools);
    if (task.requiredTools.some((name) => !isBuiltinToolName(name) || disabled.has(name)))
      throw new ClientError("BAD_REQUEST", `A required tool is unavailable for ${task.key}.`);
  }
}

/** Review, release and message receipt are one commit. A worker losing its lease cannot publish a plan. */
export async function applyTeamPlan(
  deps: Dependencies,
  run: Run,
  sender: { id: string; name: string },
  change: TeamPlanChange,
  effect: string,
) {
  const lease = runLeaseFor(deps, run.id);
  const id = run.teamStep?.execution.id;
  if (!id || !lease || sender.id !== run.botId)
    throw new ClientError("FORBIDDEN", "This turn cannot plan team work.");
  const { after, view } = await withTransactionRetry(() =>
    deps.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM bot_team_executions WHERE id=${id} AND "spaceId"=${run.spaceId} AND "userId"=${run.userId} FOR UPDATE`;
      const execution = await tx.botTeamExecution.findFirst({
        where: {
          id,
          userId: run.userId,
          spaceId: run.spaceId,
          stoppedAt: null,
          steps: {
            some: {
              id: run.id,
              run: {
                botId: run.botId,
                threadId: run.threadId,
                status: "running",
                leaseOwner: lease.owner,
                leaseFence: lease.fence,
              },
            },
          },
        },
      });
      if (!execution) throw new ClientError("CONFLICT", "The team or turn has stopped.");
      await assertRunCanWriteHistory(tx, run.id, { lease });
      const team = executionRoster(execution);
      if (team.members[0]?.botId !== run.botId)
        throw new ClientError("FORBIDDEN", "Only the lead can change the plan.");
      const plan = readTeamPlan(execution);
      if (plan.confirmedAt)
        throw new ClientError("CONFLICT", "The requester already confirmed the result.");
      const after: (() => Promise<void>)[] = [];
      const approvals = new Map<string, boolean>();
      const results = await completedResults(tx, id, run, plan.tasks, approvals);
      if (plan.workflowVersion && change.tasks.length)
        throw new ClientError(
          "BAD_REQUEST",
          "This request follows a published workflow. Review existing tasks only.",
        );
      const start = plan.workflowVersion && plan.applied.length === 0;
      if (!plan.workflowVersion && change.tasks.some((t) => t.useGoal))
        throw new ClientError(
          "BAD_REQUEST",
          "Only published workflows may include the full request.",
        );
      if (
        !plan.applied.includes(effect) &&
        (start || change.tasks.length || change.reviews.length)
      ) {
        const next = changeTeamPlan(plan, team, change, results, approvals);
        if (!next.tasks) throw new ClientError("BAD_REQUEST", next.error);
        await releaseTeamTasks(
          deps,
          tx,
          { ...run, teamStep: { execution } },
          sender,
          plan,
          next,
          results,
          new Set(change.tasks.map((t) => t.key)),
          execution.deliveries,
          after,
        );
        plan.applied.push(effect);
        // Only the lead turn that accepted the last result announces completion.
        if (plan.tasks.every((t) => t.acceptedRunId || t.skipped)) plan.closingRunId = run.id;
        else delete plan.closingRunId;
        if (
          change.reviews.some((r) =>
            plan.tasks.some((t) => t.key === r.key && (t.decisionReason || t.choicePending)),
          )
        )
          plan.decisionRunId = run.id;
        await tx.botTeamExecution.update({
          where: { id },
          data: {
            plan,
            needsDecision: plan.tasks.some(
              (t) => !!t.decisionReason || !!t.choicePending || !!t.stopped || !!t.paused,
            ),
          },
          select: { id: true },
        });
      }
      const view = plan.tasks.map((t) => {
        const latest = t.attempts.at(-1);
        return {
          key: t.key,
          botId: t.botId,
          workflowVersion: plan.workflowVersion,
          required: t.required ?? true,
          requiredTools: t.requiredTools,
          deliverable: t.deliverable,
          dependsOn: t.dependsOn,
          attempt: t.attempts.length,
          criterion: t.criterion,
          round: t.round,
          outcome: t.outcome,
          status: t.stopped
            ? "stopped"
            : t.decisionReason || t.choicePending
              ? "awaiting_requester"
              : t.replacementPending
                ? "pending"
                : t.skipped
                  ? "skipped"
                  : t.acceptedRunId
                    ? "accepted"
                    : !latest
                      ? "pending"
                      : results.has(latest.runId)
                        ? "review"
                        : "assigned",
        };
      });
      return { after, view };
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
  await Promise.all(after.map((notify) => notify()));
  if (!after.length && change.reviews.length)
    await deps.events.publishSpaceChange?.(run.spaceId, "runs");
  return view;
}

export async function releaseTeamTasks(
  deps: Dependencies,
  tx: Prisma.TransactionClient,
  run: Run,
  sender: { id: string; name: string },
  plan: TeamPlan,
  next: Extract<ReturnType<typeof changeTeamPlan>, { tasks: TeamPlanTask[] }>,
  results: Map<string, string>,
  additions: Set<string>,
  deliveries: number,
  after: (() => Promise<void>)[],
  fromRequester = false,
) {
  const id = run.teamStep!.execution.id;
  const paused = run.teamStep!.execution.pausedAt;
  const ready = next.ready.filter((task) => !task.paused && !paused);
  if (deliveries + ready.length > TEAM_ASSIGNMENT_LIMIT)
    throw new ClientError("CONFLICT", "The team reached its assignment limit.");

  await validateAssignees(
    tx,
    run.spaceId,
    next.tasks.filter((t) => additions.has(t.key) || next.ready.includes(t)),
  );
  for (const task of next.ready) {
    const reason = next.revisions.get(task.key) ?? task.pendingReason;
    if (task.paused || paused) {
      if (reason) {
        task.pendingReason = reason;
        task.replacementPending = true;
      }
      continue;
    }
    delete task.pendingReason;
    const inputs = task.dependsOn.flatMap((key) => {
      const prerequisite = next.tasks.find((t) => t.key === key)!;
      if (prerequisite.skipped) return [];
      const text = results.get(prerequisite.acceptedRunId ?? "");
      if (!text)
        throw new ClientError("CONFLICT", `The accepted result for ${key} is unavailable.`);
      return [{ key, text }];
    });
    const { message, ranges } = assignmentText(
      task,
      reason,
      inputs,
      task.useGoal ? plan.goalInput : undefined,
    );
    const sent = await messageBot(
      deps,
      run,
      sender,
      {
        intent: "request",
        bot_id: task.botId,
        message,
        deliveryKey: `team-work:${id}:${task.key}:${task.attempts.length + 1}`,
      },
      { batch: { tx, after }, ...(fromRequester ? { returnFrom: "ended" as const } : {}) },
    );
    if (!sent.ok) throw new ClientError("CONFLICT", sent.error);
    if (!("runId" in sent) || !sent.runId)
      throw new ClientError("CONFLICT", "Could not link the assignment.");
    delete task.replacementPending;
    task.attempts.push({
      runId: sent.runId,
      ...(task.round ? { round: task.round } : {}),
      ...(task.retryOf ? { retryOf: task.retryOf } : {}),
      ...(ranges.length ? { inputs: ranges } : {}),
      ...(reason ? { reason } : {}),
    });
    delete task.retryOf;
  }
  plan.tasks = next.tasks;
}
