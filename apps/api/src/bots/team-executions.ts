import type { Actor, BotTeam, TeamExecution } from "@rakazo/contracts";
import { RunStatus } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  ClientError,
  runFailureError,
  selectableMessageText,
  WAITING_ON_USER_RUN_STATUSES,
  WORKING_RUN_STATUSES,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  readTeamPlan,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import type { RouterDeps } from "../router.js";
import { cancelThreadRuns, finishThreadStop } from "../threads/thread-stop.js";

const owner = ({ spaceId, userId }: Actor) => ({ spaceId, userId });
const missing = () => new ClientError("NOT_FOUND", "Team request not found.");
const visible = (actor: Actor) => ({
  ...owner(actor),
  thread: { spaceId: actor.spaceId, OR: [{ memberUserId: null }, { memberUserId: actor.userId }] },
});
const active = { in: [...ACTIVE_RUN_STATUSES] };
const fields = {
  id: true,
  teamId: true,
  createdAt: true,
  stoppedAt: true,
  version: true,
  plan: true,
};
const messageFields = { id: true, blocks: true, threadId: true, replyToMessageId: true };
type Source = Prisma.MessageGetPayload<{ select: typeof messageFields }>;
function incoming(source: Source | null, threadId: string) {
  const blocks = source?.threadId === threadId ? storedMessageBlocks(source) : [];
  const fromBot = blocks.find((block) => block.kind === "bot_message_received");
  return {
    intent: fromBot?.intent,
    instruction: fromBot?.text ?? selectableMessageText({ blocks }),
    files: blocks.flatMap((b) =>
      b.kind === "image" || b.kind === "file" ? [{ id: b.artifactId, name: b.name }] : [],
    ),
  };
}
type ExecutionFields = Prisma.BotTeamExecutionGetPayload<{ select: typeof fields }>;
function summary(row: ExecutionFields, goal: string, statuses: string[]) {
  const waiting = WAITING_ON_USER_RUN_STATUSES.some((s) => statuses.includes(s));
  const working = WORKING_RUN_STATUSES.some((s) => statuses.includes(s));
  const status: TeamExecution["status"] = row.stoppedAt
    ? working || waiting
      ? "stopping"
      : "cancelled"
    : working
      ? "working"
      : waiting
        ? "waiting"
        : statuses.includes("failed") || !statuses.length
          ? "failed"
          : statuses.includes("cancelled")
            ? "cancelled"
            : readTeamPlan(row).tasks.some((t) => !t.acceptedRunId && !t.skipped)
              ? "review"
              : "completed";
  return {
    id: row.id,
    teamId: row.teamId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    status,
    goal,
  };
}

// A lead may change before an old request finishes. Use the original run to find that chat.
export async function leadRequests(db: PrismaClient, actor: Actor, botId: string) {
  const roots = await db.botTeamStep.findMany({
    where: {
      parentRunId: null,
      run: { ...visible(actor), botId },
      execution: {
        ...owner(actor),
        stoppedAt: null,
        steps: { some: { run: { ...visible(actor), status: active } } },
      },
    },
    select: {
      executionId: true,
      run: { select: { threadId: true, sourceMessage: { select: messageFields } } },
    },
    orderBy: { createdAt: "desc" },
  });
  return roots.map(({ executionId, run }) => ({
    id: executionId,
    goal: incoming(run.sourceMessage, run.threadId).instruction.slice(0, 140),
  }));
}

export async function teamActivity(db: PrismaClient, actor: Actor) {
  const steps = await db.botTeamStep.findMany({
    where: { execution: owner(actor), run: { ...visible(actor), status: active } },
    select: { execution: { select: { teamId: true } }, run: { select: { status: true } } },
  });
  const result = new Map<string, BotTeam["activity"]>();
  for (const {
    execution: { teamId },
    run,
  } of steps) {
    if (WAITING_ON_USER_RUN_STATUSES.some((s) => s === run.status)) result.set(teamId, "waiting");
    else if (!result.has(teamId)) result.set(teamId, "working");
  }
  return result;
}

export async function teamHistory(
  db: PrismaClient,
  actor: Actor,
  input: { teamId: string; before?: string },
) {
  const where = { ...owner(actor), teamId: input.teamId };
  if (
    input.before &&
    !(await db.botTeamExecution.findFirst({
      where: { ...where, id: input.before },
      select: { id: true },
    }))
  )
    throw missing();
  const rows = await db.botTeamExecution.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 30,
    ...(input.before ? { cursor: { id: input.before }, skip: 1 } : {}),
    select: {
      ...fields,
      steps: {
        where: { run: visible(actor) },
        select: { id: true, parentRunId: true, run: { select: { status: true } } },
      },
    },
  });
  const roots = rows.flatMap((row) =>
    row.steps.filter((step) => !step.parentRunId).map((step) => step.id),
  );
  const inputs = await db.run.findMany({
    where: { ...visible(actor), id: { in: roots } },
    select: { id: true, threadId: true, sourceMessage: { select: messageFields } },
  });
  const goals = new Map(
    inputs.map((run) => [
      run.id,
      incoming(run.sourceMessage, run.threadId).instruction.slice(0, 200),
    ]),
  );
  return rows.map((row) =>
    summary(
      row,
      goals.get(row.steps.find((step) => !step.parentRunId)?.id ?? "") ?? "",
      row.steps.map((s) => s.run.status),
    ),
  );
}

export async function readTeamExecution(
  db: PrismaClient,
  actor: Actor,
  id: string,
): Promise<TeamExecution> {
  const row = await db.botTeamExecution.findFirst({
    where: { ...owner(actor), id },
    select: {
      ...fields,
      steps: {
        where: { run: visible(actor) },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          parentRunId: true,
          run: {
            select: {
              threadId: true,
              botId: true,
              error: true,
              bot: { select: { archivedAt: true } },
              status: true,
              startedAt: true,
              completedAt: true,
              createdAt: true,
              sourceMessage: { select: messageFields },
              attempts: {
                orderBy: { startedAt: "asc" },
                select: { status: true, startedAt: true, finishedAt: true },
              },
            },
          },
        },
      },
    },
  });
  if (!row) throw missing();
  // Read only messages produced in these exact runs. Never fall back to a bot's chat history.
  const threads = new Map(row.steps.map((s) => [s.id, s.run.threadId]));
  const messages = await db.message.findMany({
    where: { role: "bot", runId: { in: [...threads.keys()] }, thread: visible(actor).thread },
    select: { ...messageFields, runId: true },
    orderBy: { seq: "asc" },
  });
  const results = new Map<string, string>();
  const outputs = new Map<string, { id: string; name: string }[]>();
  for (const message of messages) {
    if (!message.runId || threads.get(message.runId) !== message.threadId) continue;
    const blocks = storedMessageBlocks(message);
    const files = blocks.flatMap((b) =>
      b.kind === "image" || b.kind === "file" ? [{ id: b.artifactId, name: b.name }] : [],
    );
    if (files.length) outputs.set(message.runId, [...(outputs.get(message.runId) ?? []), ...files]);
    const result = blocks
      .flatMap((b) =>
        b.kind === "text" ||
        b.kind === "ask" ||
        (b.kind === "bot_message_sent" && b.intent === "result")
          ? [b.text]
          : [],
      )
      .join("\n");
    if (result) results.set(message.runId, result);
  }
  const steps = row.steps.map(({ id, parentRunId, run }) => {
    const input = incoming(run.sourceMessage, run.threadId);
    return {
      id,
      parentRunId,
      botId: run.botId,
      status: RunStatus.parse(run.status),
      attempts: run.attempts.length,
      error: runFailureError({ type: `run.${run.status}`, payload: { error: run.error } }),
      timeline: run.attempts.map((a) => ({
        status: RunStatus.safeParse(a.status).data ?? null,
        start: a.startedAt.toISOString(),
        end: a.finishedAt?.toISOString() ?? null,
      })),
      createdAt: run.createdAt.toISOString(),
      startedAt: run.startedAt?.toISOString() ?? null,
      completedAt: run.completedAt?.toISOString() ?? null,
      ...input,
      files: [
        ...new Map([...input.files, ...(outputs.get(id) ?? [])].map((f) => [f.id, f])).values(),
      ],
      sourceMessageId: run.sourceMessage?.id ?? null,
      replyToMessageId: run.sourceMessage?.replyToMessageId ?? null,
      result: results.get(id) ?? "",
    };
  });
  return {
    ...summary(
      row,
      steps.find((s) => !s.parentRunId)?.instruction ?? "",
      steps.map((s) => s.status),
    ),
    steps,
    tasks: readTeamPlan(row).tasks,
    leadUnavailable: !!row.steps.find((step) => !step.parentRunId)?.run.bot.archivedAt,
  };
}

async function prepareStop(tx: Prisma.TransactionClient, actor: Actor, id: string) {
  const where = { ...owner(actor), id };
  // Fence new deliveries before collecting work. A concurrent send either commits first and
  // is included here, or sees stoppedAt when it claims the next delivery.
  const changed = await tx.botTeamExecution.updateMany({
    where: { ...where, stoppedAt: null, steps: { some: { run: { status: active } } } },
    data: { stoppedAt: new Date() },
  });
  if (!changed.count) {
    const row = await tx.botTeamExecution.findFirst({ where, select: { stoppedAt: true } });
    if (!row) throw missing();
    return row.stoppedAt ? [] : null;
  }
  const runs = await tx.run.findMany({
    where: { ...owner(actor), teamStep: { executionId: id }, status: active },
    orderBy: { threadId: "asc" },
    select: { id: true, threadId: true, botId: true },
  });
  const stops = [];
  for (const run of runs) {
    const target = { kind: "bot" as const, threadId: run.threadId, botId: run.botId };
    const stop = await cancelThreadRuns(actor, target, undefined, {
      executionId: id,
      runId: run.id,
    })(tx);
    stops.push({ target, stop });
  }
  return stops;
}
export async function archiveTeamRequests(
  tx: Prisma.TransactionClient,
  deps: RouterDeps,
  actor: Actor,
  teamId: string,
  stopMine?: boolean,
) {
  const rows = await tx.botTeamExecution.findMany({
    where: {
      ...owner(actor),
      teamId,
      stoppedAt: null,
      steps: { some: { run: { status: active } } },
    },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  if (rows.length && stopMine === undefined)
    throw new ClientError(
      "CONFLICT",
      "You have requests in progress. Reopen the team and choose whether to stop them.",
    );
  const stops: NonNullable<Awaited<ReturnType<typeof prepareStop>>> = [];
  if (stopMine)
    for (const row of rows) stops.push(...((await prepareStop(tx, actor, row.id)) ?? []));
  return async () =>
    Promise.all(stops.map(({ target, stop }) => finishThreadStop(deps, actor, target, stop)));
}
export async function stopTeamExecution(deps: RouterDeps, actor: Actor, id: string) {
  const changes = await withTransactionRetry(() =>
    deps.prisma.$transaction((tx) => prepareStop(tx, actor, id), THREAD_LOCK_TRANSACTION_OPTIONS),
  );
  if (!changes) return { stopped: false };
  await Promise.all(changes.map(({ target, stop }) => finishThreadStop(deps, actor, target, stop)));
  return { stopped: true };
}
