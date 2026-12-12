import type { Actor, BotTeam, TeamExecution, TeamHistoryInput } from "@rakazo/contracts";
import { BotTeamDefinitionSchema, RunStatus, TeamLimitReason } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  ClientError,
  runFailureError,
  selectableMessageText,
  teamRevision,
  WAITING_ON_USER_RUN_STATUSES,
  WORKING_RUN_STATUSES,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  readJsonColumn,
  readTeamPlan,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  teamProcessingMs,
  teamRequestStatus,
  teamUsage,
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
  pausedAt: true,
  needsDecision: true,
  version: true,
  plan: true,
};
const messageFields = {
  createdAt: true,
  id: true,
  blocks: true,
  threadId: true,
  replyToMessageId: true,
};
type Source = Prisma.MessageGetPayload<{ select: typeof messageFields }>;
function incoming(source: Source | null, threadId: string) {
  const blocks = source?.threadId === threadId ? storedMessageBlocks(source) : [];
  const fromBot = blocks.find((block) => block.kind === "bot_message_received");
  return {
    senderId: fromBot?.fromBotId,
    receivedAt: fromBot ? source?.createdAt.toISOString() : undefined,
    intent: fromBot?.intent,
    instruction: fromBot?.text ?? selectableMessageText({ blocks }),
    files: blocks.flatMap((b) =>
      b.kind === "image" || b.kind === "file" ? [{ id: b.artifactId, name: b.name }] : [],
    ),
  };
}
type ExecutionFields = Prisma.BotTeamExecutionGetPayload<{ select: typeof fields }>;
function summary(
  row: ExecutionFields,
  goal: string,
  steps: { id: string; parentRunId: string | null; status: string }[],
) {
  const status = teamRequestStatus(row, steps);
  return {
    id: row.id,
    teamId: row.teamId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    status,
    goal,
  };
}

export function openTeamRequest(actor: Actor): Prisma.BotTeamExecutionWhereInput {
  return {
    ...owner(actor),
    stoppedAt: null,
    OR: [
      { needsDecision: true },
      { pausedAt: { not: null } },
      { steps: { some: { run: { ...visible(actor), status: active } } } },
    ],
  };
}

// A lead may change before an old request finishes. Use the original run to find that chat.
export async function leadRequests(db: PrismaClient, actor: Actor, botId: string) {
  const roots = await db.botTeamStep.findMany({
    where: {
      parentRunId: null,
      run: { ...visible(actor), botId },
      execution: openTeamRequest(actor),
    },
    select: {
      executionId: true,
      run: {
        select: {
          threadId: true,
          trigger: true,
          task: { select: { prompt: true } },
          sourceMessage: { select: messageFields },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  return roots.map(({ executionId, run }) => ({
    id: executionId,
    goal: (run.trigger === "routine"
      ? run.task.prompt
      : incoming(run.sourceMessage, run.threadId).instruction
    ).slice(0, 140),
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
  const holds = await db.botTeamExecution.findMany({
    where: {
      ...owner(actor),
      stoppedAt: null,
      OR: [{ needsDecision: true }, { pausedAt: { not: null } }],
    },
    select: { teamId: true },
  });
  for (const h of holds) result.set(h.teamId, "waiting");
  return result;
}

export async function teamHistory(db: PrismaClient, actor: Actor, input: TeamHistoryInput) {
  // Only the requester's own history is visible, even in a shared space.
  const where = {
    ...owner(actor),
    teamId: input.teamId,
    ...(input.days ? { createdAt: { gte: new Date(Date.now() - input.days * 86_400_000) } } : {}),
  };
  if (
    input.before &&
    !(await db.botTeamExecution.findFirst({
      where: { ...where, id: input.before },
      select: { id: true },
    }))
  )
    throw missing();
  // Status depends on the encrypted plan. Inspect pages of metadata before opening message bodies.
  const matches: { item: ReturnType<typeof summary>; root: string | undefined }[] = [];
  let cursor = input.before;
  do {
    const rows = await db.botTeamExecution.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 30,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        ...fields,
        steps: {
          where: { run: visible(actor) },
          select: { id: true, parentRunId: true, run: { select: { status: true } } },
        },
      },
    });
    for (const row of rows) {
      const item = summary(
        row,
        "",
        row.steps.map((s) => ({ id: s.id, parentRunId: s.parentRunId, status: s.run.status })),
      );
      if (!input.status || item.status === input.status)
        matches.push({ item, root: row.steps.find((s) => !s.parentRunId)?.id });
      if (matches.length === 30) break;
    }
    cursor = rows.length === 30 ? rows.at(-1)?.id : undefined;
  } while (cursor && matches.length < 30);
  const roots = matches.flatMap(({ root }) => (root ? [root] : []));
  const inputs = await db.run.findMany({
    where: { ...visible(actor), id: { in: roots } },
    select: {
      id: true,
      threadId: true,
      sourceMessage: { select: messageFields },
      trigger: true,
      task: { select: { prompt: true } },
    },
  });
  const goals = new Map(
    inputs.map((run) => [
      run.id,
      (run.trigger === "routine"
        ? run.task.prompt
        : incoming(run.sourceMessage, run.threadId).instruction
      ).slice(0, 200),
    ]),
  );
  return matches.map(({ item, root }) => ({ ...item, goal: goals.get(root ?? "") ?? "" }));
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
      definition: true,
      budgetCents: true,
      limitReason: true,
      deliveries: true,
      calls: {
        select: { runId: true, tokens: true, spentMicros: true, heldMicros: true, estimated: true },
      },
      steps: {
        where: { run: visible(actor) },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          parentRunId: true,
          pausedAt: true,
          run: {
            select: {
              threadId: true,
              botId: true,
              error: true,
              trigger: true,
              task: { select: { prompt: true } },
              effects: { where: { spaceId: actor.spaceId }, select: { status: true, kind: true } },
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
  const plan = readTeamPlan(row);
  // Read only messages produced in these exact runs. Never fall back to a bot's chat history.
  const threads = new Map(row.steps.map((s) => [s.id, s.run.threadId]));
  const messages = await db.message.findMany({
    where: { role: "bot", runId: { in: [...threads.keys()] }, thread: visible(actor).thread },
    select: { ...messageFields, runId: true },
    orderBy: { seq: "asc" },
  });
  const results = new Map<string, string>();
  const actions = new Map<string, { actionMessageId: string; needsApproval: boolean }>();
  const approvals: TeamExecution["approvals"] = [];
  const bots = new Map(row.steps.map((s) => [s.id, s.run.botId]));
  const outputs = new Map<string, { id: string; name: string }[]>();
  for (const message of messages) {
    if (!message.runId || threads.get(message.runId) !== message.threadId) continue;
    const blocks = storedMessageBlocks(message);
    for (const b of blocks)
      if (b.kind === "ask" && b.approvalEffectId)
        approvals.push({
          messageId: message.id,
          botId: bots.get(message.runId)!,
          at: message.createdAt.toISOString(),
          state: b.expired ? "expired" : b.status === "answered" ? "answered" : "pending",
        });
    const ask = blocks.find(
      (b) => b.kind === "ask" && b.status !== "answered" && !b.dismissed && !b.expired,
    );
    if (ask?.kind === "ask")
      actions.set(message.runId, {
        actionMessageId: message.id,
        needsApproval: !!ask.approvalEffectId,
      });
    const files = blocks.flatMap((b) =>
      b.kind === "image" || b.kind === "file" ? [{ id: b.artifactId, name: b.name }] : [],
    );
    if (files.length) outputs.set(message.runId, [...(outputs.get(message.runId) ?? []), ...files]);
    const result = blocks
      .flatMap((b) =>
        b.kind === "text" ||
        (b.kind === "ask" && b.input !== "secret" && !b.approvalEffectId) ||
        (b.kind === "bot_message_sent" && b.intent === "result")
          ? [b.text]
          : [],
      )
      .join("\n");
    if (result) results.set(message.runId, result);
  }
  const steps = row.steps.map(({ id, parentRunId, run, pausedAt }) => {
    const input = incoming(run.sourceMessage, run.threadId);
    if (!parentRunId && run.trigger === "routine") input.instruction = run.task.prompt;
    return {
      id,
      parentRunId,
      botId: run.botId,
      usage: teamUsage(row.calls.filter((c) => c.runId === id)),
      status: RunStatus.parse(run.status),
      attempts: run.attempts.length,
      paused: !!(pausedAt || row.pausedAt),
      ...(run.status === "waiting_input" ? actions.get(id) : {}),
      outcomeUnknown: run.effects.some(
        (e) =>
          ["uncertain", "media_submitting", "media_pending", "media_polling"].includes(e.status) ||
          (e.status === "executing" && !WORKING_RUN_STATUSES.some((s) => s === run.status)),
      ),
      completedEffects: run.effects.filter(
        (e) => ["completed", "media_completed"].includes(e.status) && e.kind !== "message_bot",
      ).length,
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
      receivedFiles: input.files,
      files: [
        ...new Map([...input.files, ...(outputs.get(id) ?? [])].map((f) => [f.id, f])).values(),
      ],
      sourceMessageId: run.sourceMessage?.id ?? null,
      replyToMessageId: run.sourceMessage?.replyToMessageId ?? null,
      result: results.get(id) ?? "",
    };
  });
  const root = row.steps.find((s) => !s.parentRunId)?.run;
  const files = root ? incoming(root.sourceMessage, root.threadId).files : [];
  const artifactIds = [...new Set(steps.flatMap((s) => s.files.map((f) => f.id)))];
  const allowed = artifactIds.length
    ? await db.artifact.findMany({
        where: {
          spaceId: actor.spaceId,
          id: { in: artifactIds },
          groupId: null,
          OR: [{ memberUserId: null }, { memberUserId: actor.userId }],
        },
        select: { id: true, botId: true },
      })
    : [];
  const permitted = new Map(allowed.map((a) => [a.id, a.botId]));
  for (const step of steps) {
    step.files = step.files.filter((file) => permitted.has(file.id));
    step.receivedFiles = step.receivedFiles.filter((file) => permitted.has(file.id));
  }
  return {
    ...summary(row, steps.find((s) => !s.parentRunId)?.instruction ?? "", steps),
    sourceExecutionId: plan.sourceExecutionId,
    stoppedAt: row.stoppedAt?.toISOString(),
    attachments: files.map((f) => ({
      ...f,
      available: permitted.has(f.id) && permitted.get(f.id) === root?.botId,
    })),
    approvals,
    ...(!row.stoppedAt && steps.some((s) => s.outcomeUnknown) ? { status: "review" as const } : {}),
    steps,
    budgetCents: row.budgetCents,
    limitReason: row.stoppedAt ? undefined : TeamLimitReason.safeParse(row.limitReason).data,
    deliveries: row.deliveries,
    usage: teamUsage(row.calls),
    processingMs: await teamProcessingMs(db, id),
    canStop:
      !row.stoppedAt &&
      (row.needsDecision ||
        !!row.pausedAt ||
        steps.some((s) => active.in.some((status) => status === s.status))),
    tasks: plan.tasks,
    decisions: plan.decisions,
    confirmedAt: plan.confirmedAt,
    workflowVersion: plan.workflowVersion,
    partners: plan.partners,
    cycleBlocked: plan.cycleBlocked,
    pausedAt: row.pausedAt?.toISOString(),
    revision: teamRevision(plan),
    roster: readJsonColumn(
      BotTeamDefinitionSchema,
      row.definition,
      { table: "bot_team_executions", column: "definition", id },
      "reject",
    ),
    leadUnavailable: !!row.steps.find((step) => !step.parentRunId)?.run.bot.archivedAt,
  };
}

async function prepareStop(tx: Prisma.TransactionClient, actor: Actor, id: string) {
  const where = { ...owner(actor), id };
  // Fence new deliveries before collecting work. A concurrent send either commits first and
  // is included here, or sees stoppedAt when it claims the next delivery.
  const changed = await tx.botTeamExecution.updateMany({
    where: {
      ...where,
      stoppedAt: null,
      OR: [
        { needsDecision: true },
        { pausedAt: { not: null } },
        { steps: { some: { run: { status: active } } } },
      ],
    },
    data: { stoppedAt: new Date(), pausedAt: null, needsDecision: false },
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
  await tx.run.updateMany({
    where: {
      ...owner(actor),
      teamStep: { executionId: id },
      trigger: "bot_message",
      botOutcomeReturnedAt: null,
    },
    data: { botOutcomeReturnedAt: new Date() },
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
      OR: [
        { needsDecision: true },
        { pausedAt: { not: null } },
        { steps: { some: { run: { status: active } } } },
      ],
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
