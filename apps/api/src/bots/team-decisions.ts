import { completedTeamResults, releaseTeamTasks, wakeRun } from "@rakazo/adapters";
import type { Actor, TeamDecision } from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  ClientError,
  changeTeamPlan,
  dependentTasks,
  relatedTeamSteps,
  teamRevision,
} from "@rakazo/core";
import {
  readJsonColumn,
  readTeamPlan,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import type { RouterDeps } from "../router.js";
import { cancelThreadRuns, finishThreadStop } from "../threads/thread-stop.js";

function conflict(message: string): never {
  throw new ClientError("CONFLICT", message);
}

export async function decideTeamTask(deps: RouterDeps, actor: Actor, input: TeamDecision) {
  const { spaceId, userId } = actor;
  const { id, operation, clientNonce } = input;
  const { after, revision } = await withTransactionRetry(() =>
    deps.prisma.$transaction(async (tx) => {
      const after: (() => Promise<void>)[] = [];
      await tx.$queryRaw`SELECT id FROM bot_team_executions WHERE id=${id} AND "spaceId"=${spaceId} AND "userId"=${userId} FOR UPDATE`;
      const row = await tx.botTeamExecution.findFirst({ where: { id, spaceId, userId } });
      if (!row) throw new ClientError("NOT_FOUND", "Team request not found.");
      const plan = readTeamPlan(row);
      const revision = teamRevision(plan);
      const decisions = plan.decisions ?? [];
      const prior = decisions.find((d) => d.clientNonce === clientNonce);
      if (prior) {
        if (JSON.stringify(prior.operation) !== JSON.stringify(operation))
          conflict("That decision has already been recorded.");
        return { after, revision };
      }
      if (revision !== input.revision) conflict("The plan changed. Review the new version.");
      if (row.stoppedAt || plan.confirmedAt) conflict("This request has ended.");
      const team = readJsonColumn(
        BotTeamDefinitionSchema,
        row.definition,
        { table: "bot_team_executions", column: "definition", id },
        "reject",
      );
      const steps = await tx.botTeamStep.findMany({
        where: {
          executionId: id,
          run: {
            spaceId,
            userId,
            thread: { spaceId, OR: [{ memberUserId: null }, { memberUserId: userId }] },
          },
        },
        select: {
          parentRunId: true,
          pausedAt: true,
          run: {
            select: {
              id: true,
              spaceId: true,
              userId: true,
              botId: true,
              threadId: true,
              sourceMessageId: true,
              status: true,
              bot: {
                select: { id: true, name: true, archivedAt: true, disabledBuiltinTools: true },
              },
              effects: { where: { spaceId }, select: { status: true, kind: true } },
            },
          },
        },
      });
      const runs = steps.map((step) => step.run);
      const related = (ids: string[]) =>
        relatedTeamSteps(
          steps.map((step) => ({ id: step.run.id, parentRunId: step.parentRunId })),
          plan.tasks,
          new Set(ids),
        );
      const lead = steps.find((step) => step.parentRunId === null)?.run;
      const toggle =
        operation.action === "budget" ||
        operation.action === "pause" ||
        operation.action === "resume";
      if (
        !lead ||
        lead.botId !== team.members[0]?.botId ||
        (!toggle && lead.status !== "completed")
      )
        conflict("The lead must finish planning first.");
      const run = { ...lead, teamStep: { execution: row } };
      if (row.pausedAt && operation.action !== "resume" && operation.action !== "budget")
        conflict("Resume the request first.");
      const active = (status: string) => ACTIVE_RUN_STATUSES.some((s) => s === status);
      const unverified = (record: typeof lead) =>
        record.effects.some((e) =>
          ["uncertain", "executing", "media_submitting", "media_pending", "media_polling"].includes(
            e.status,
          ),
        );
      const at = new Date().toISOString();
      const release = async () => {
        const results = await completedTeamResults(tx, id, run, plan.tasks);
        const next = changeTeamPlan(plan, team, { tasks: [], reviews: [] }, results);
        if (!next.tasks) throw new ClientError("BAD_REQUEST", next.error);
        if (
          next.ready.length &&
          (lead.bot.archivedAt || lead.bot.disabledBuiltinTools.includes("message_bot"))
        )
          conflict("The lead cannot delegate new work.");
        await releaseTeamTasks(
          deps,
          tx,
          run,
          lead.bot,
          plan,
          next,
          results,
          new Set(operation.action === "change" ? [operation.key] : []),
          row.deliveries,
          after,
          true,
        );
      };
      if (operation.action === "budget") {
        if (
          !runs.some((r) => active(r.status)) &&
          !plan.tasks.some((t) => !t.acceptedRunId && !t.skipped)
        )
          conflict("This request has ended.");
        if (operation.budgetCents !== null) {
          const costs = await tx.botTeamCall.findMany({
            where: { executionId: id },
            select: { heldMicros: true, spentMicros: true },
          });
          if (costs.some((c) => c.heldMicros === null && c.spentMicros === null))
            conflict("A previous call has no known cost bound.");
          const used = costs.reduce((sum, c) => sum + (c.spentMicros ?? c.heldMicros ?? 0n), 0n);
          if (used > BigInt(operation.budgetCents) * 10000n)
            conflict("The limit is below current charges and reservations.");
        }
        row.budgetCents = operation.budgetCents;
      } else if (operation.action === "pause" || operation.action === "resume") {
        const pause = operation.action === "pause";
        const task = operation.key ? plan.tasks.find((t) => t.key === operation.key) : undefined;
        if (
          operation.key &&
          (!task ||
            task.stopped ||
            task.skipped ||
            (pause && (task.acceptedRunId || task.choicePending || task.exhausted)))
        )
          conflict("Choose a pending task.");
        if (pause === Boolean(task ? task.paused : row.pausedAt))
          conflict("The pause state changed.");
        if (
          pause &&
          !task &&
          !runs.some((r) => active(r.status)) &&
          !plan.tasks.some((t) => !t.skipped && !t.acceptedRunId)
        )
          conflict("This request has ended.");
        const pausedAt = pause ? new Date() : null;
        const current = task && !task.replacementPending ? task.attempts.at(-1)?.runId : undefined;
        const branch = related(current ? [current] : []);
        const scoped = task
          ? steps.filter((s) => branch.has(s.run.id))
          : steps.filter((s) => !s.pausedAt);
        if (task) {
          if (row.pausedAt) conflict("Resume the request before its tasks.");
          task.paused = pause;
          await tx.botTeamStep.updateMany({
            where: { executionId: id, id: { in: scoped.map((s) => s.run.id) } },
            data: { pausedAt },
          });
        } else {
          if (!pause && (row.limitReason === "time" || row.limitReason === "calls"))
            conflict("The execution limit has been reached.");
          if (!pause) row.limitReason = null;
          row.pausedAt = pausedAt;
          // A release below reads the sender again in this transaction.
          if (!pause)
            await tx.botTeamExecution.update({
              where: { id },
              data: { pausedAt: null },
              select: { id: true },
            });
        }
        if (!pause) {
          const membership = await tx.spaceMember.findUnique({
            where: { spaceId_userId: { spaceId, userId } },
            select: { id: true },
          });
          if (
            !membership ||
            lead.bot.archivedAt ||
            scoped.some((s) => active(s.run.status) && s.run.bot.archivedAt)
          )
            conflict("An assigned bot or requester is unavailable.");
          if (scoped.some((s) => unverified(s.run)))
            conflict("Check pending external actions before resuming.");
          for (const step of scoped)
            if (step.run.status === "queued" || step.run.status === "waiting_input")
              after.push(async () => {
                await wakeRun(deps.jobs, step.run.id);
              });
          if (lead.status === "completed") await release();
        }
      } else if (operation.action === "yes" || operation.action === "no") {
        const task = plan.tasks.find((t) => t.key === operation.key);
        const latest = task?.attempts.at(-1);
        if (
          !task?.choicePending ||
          !latest ||
          task.stopped ||
          task.paused ||
          task.skipped ||
          task.replacementPending
        )
          conflict("This path is not awaiting a choice.");
        const result = await completedTeamResults(tx, id, run, [task]);
        if (!result.has(latest.runId)) conflict("The result is unavailable.");
        delete task.choicePending;
        task.acceptedRunId = latest.runId;
        task.outcome = operation.action === "yes";
        await release();
      } else if (operation.action === "confirm") {
        if (
          !plan.tasks.length ||
          plan.tasks.some((t) => t.paused || (!t.skipped && !t.acceptedRunId)) ||
          runs.some((r) => active(r.status) || unverified(r))
        )
          conflict("Review unfinished tasks and external actions first.");
        plan.confirmedAt = at;
      } else {
        const task = plan.tasks.find((t) => t.key === operation.key);
        if (!task || task.skipped) conflict("That task is unavailable.");
        if (task.choicePending) conflict("Choose the next path first.");
        if (task.exhausted && operation.action !== "accept" && operation.action !== "skip")
          conflict("The repeat limit has been reached.");
        const latest = task.replacementPending ? undefined : task.attempts.at(-1);
        const current = runs.find((r) => r.id === latest?.runId);
        if (latest && !current) conflict("The original task is unavailable.");
        const affected =
          operation.action === "change" ? [task, ...dependentTasks(plan.tasks, task.key)] : [task];
        const ids = related(affected.flatMap((t) => t.attempts.slice(-1).map((a) => a.runId)));
        const targets = runs
          .filter((r) => ids.has(r.id))
          .sort((a, b) => a.threadId.localeCompare(b.threadId));
        const historyIds = related(affected.flatMap((t) => t.attempts.map((a) => a.runId)));
        const history = runs.filter((r) => historyIds.has(r.id));
        if (operation.action !== "stop" && history.some(unverified))
          conflict("Check the external action before continuing.");
        if (operation.action === "stop" || operation.action === "skip") {
          if (task.acceptedRunId || (task.stopped && operation.action === "stop"))
            conflict("This task has already ended.");
          if (operation.action === "skip") {
            task.required = false;
            task.skipped = true;
            delete task.stopped;
          } else task.stopped = true;
          delete task.decisionReason;
          delete task.paused;
        } else if (operation.action === "accept") {
          if (!current || task.acceptedRunId || task.stopped || !task.decisionReason)
            conflict("There is no pending decision.");
          const result = await completedTeamResults(tx, id, run, [task]);
          if (!result.has(current.id)) conflict("No result is available to accept.");
          task.acceptedRunId = current.id;
          delete task.decisionReason;
        } else {
          if (
            operation.action === "retry" &&
            !task.stopped &&
            !["failed", "cancelled"].includes(current?.status ?? "")
          )
            conflict("Only failed or stopped tasks can be retried.");
          if (
            history.some(
              (r) =>
                (operation.action !== "retry" ||
                  !task.attempts.some((a) => a.runId === r.id) ||
                  r.botId !== task.botId) &&
                r.effects.some(
                  (e) =>
                    ["completed", "media_completed"].includes(e.status) && e.kind !== "message_bot",
                ),
            )
          )
            conflict("A previous action already completed. Review it before changing the task.");
          if (operation.action === "retry" && current) {
            if (!["cancelled", "failed", "completed"].includes(current.status))
              conflict("Wait for the previous attempt to stop.");
            task.retryOf = current.id;
          }
          if (affected.some((t) => t.exhausted)) conflict("The repeat limit has been reached.");
          if (operation.action === "change") {
            task.botId = operation.botId;
            task.purpose = operation.purpose;
          }
          for (const target of affected) {
            if (target.skipped && !target.pathSkipped) continue;
            delete target.skipped;
            delete target.pathSkipped;
            delete target.outcome;
            delete target.choicePending;
            delete target.acceptedRunId;
            delete target.decisionReason;
            delete target.stopped;
            target.replacementPending = true;
          }
        }
        if (operation.action !== "accept") {
          // Retired attempts must stay retired when the worker reconciles pending deliveries.
          await tx.run.updateMany({
            where: {
              spaceId,
              userId,
              id: { in: [...ids] },
              trigger: "bot_message",
              botOutcomeReturnedAt: null,
            },
            data: { botOutcomeReturnedAt: new Date() },
          });
          for (const target of targets) {
            if (!active(target.status)) continue;
            const address = {
              kind: "bot" as const,
              threadId: target.threadId,
              botId: target.botId,
            };
            const stopped = await cancelThreadRuns(actor, address, undefined, {
              runId: target.id,
              executionId: id,
            })(tx);
            after.push(async () => {
              await finishThreadStop(deps, actor, address, stopped);
            });
          }
        }
        await release();
      }
      plan.decisions = [...decisions, { clientNonce, at, operation }];
      await tx.botTeamExecution.update({
        where: { id },
        data: {
          plan,
          pausedAt: row.pausedAt,
          budgetCents: row.budgetCents,
          limitReason: row.limitReason,
          needsDecision: plan.tasks.some(
            (t) => !!t.paused || !!t.stopped || !!t.decisionReason || !!t.choicePending,
          ),
        },
        select: { id: true },
      });
      return { after, revision: teamRevision(plan) };
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
  await Promise.all(after.map((notify) => notify()));
  await deps.events.publishSpaceChange?.(spaceId, "runs");
  return { revision };
}
