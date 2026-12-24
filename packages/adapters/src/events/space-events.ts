import type { MessageBlock } from "@rakazo/contracts";
import {
  RoutineSubscriptionsSchema,
  SPACE_EVENT_MAX_BYTES,
  SpaceEventTopicSchema,
} from "@rakazo/contracts";
import {
  botMessageHopExhausted,
  containsSecret,
  groupByRoutineModel,
  jsonRoutineEvent,
  nextBotMessageHop,
  routinesMatchingSpaceEvent,
} from "@rakazo/core";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  deliveryGroupPrefix,
  isUniqueViolation,
  spacePaused,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { currentBotMessageHop } from "../messaging/bot-messages.js";
import { routineRunModelPin } from "../models/model-selection.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import {
  isOwnerChat,
  linkedChatThread,
  OwnerChatMovedError,
} from "../threads/linked-chat-thread.js";
import { inboundDeliveryClientNonce } from "../webhooks/inbound-delivery.js";
import { formatSpaceEventPrompt, spaceEventInstructions } from "./space-events.prompt.js";

type EmitSpaceEventResult = { ok: true; topic: string } | { ok: false; error: string };

/**
 * Publish a structured Space event to all active owner routines subscribed to `topic`.
 * Always succeeds even when zero routines are subscribed.
 */
export async function emitSpaceEvent(
  deps: Pick<ExecutorDeps, "prisma" | "jobs" | "events">,
  sender: {
    spaceId: string;
    botId: string;
    botName: string;
    userId: string;
    sourceMessageId?: string | null;
  },
  input: {
    topic: unknown;
    data: unknown;
    deliveryKey: string;
    secrets: readonly string[];
  },
): Promise<EmitSpaceEventResult> {
  const currentHop = await currentBotMessageHop(deps.prisma, sender.sourceMessageId);
  const nextHop = nextBotMessageHop(currentHop);
  if (botMessageHopExhausted(nextHop)) {
    return { ok: false, error: "Event chain limit reached; nothing was emitted." };
  }
  const parsedTopic = SpaceEventTopicSchema.safeParse(input.topic);
  if (!parsedTopic.success) {
    return { ok: false, error: parsedTopic.error.issues[0]?.message ?? "Invalid event topic." };
  }
  const topic = parsedTopic.data;
  const rawData = input.data === undefined ? {} : input.data;
  if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
    return { ok: false, error: "Event data must be a JSON object." };
  }
  const data = rawData as Record<string, unknown>;
  let serialized: string;
  try {
    serialized = JSON.stringify(data);
  } catch {
    return { ok: false, error: "Event data must be valid JSON." };
  }
  if (Buffer.byteLength(serialized, "utf8") > SPACE_EVENT_MAX_BYTES) {
    return { ok: false, error: "Event data exceeds the 64 KB size limit." };
  }
  if (containsSecret(data, [...input.secrets])) {
    return { ok: false, error: "Event data cannot contain secrets." };
  }
  if (await spacePaused(deps.prisma, sender.spaceId)) {
    return { ok: true, topic };
  }

  const source = await deps.prisma.bot.findFirst({
    where: { id: sender.botId, spaceId: sender.spaceId, archivedAt: null },
    select: { access: true },
  });
  if (!source || source.access === "selected")
    return { ok: false, error: "bots with restricted access cannot send messages to other bots" };
  const rows = await deps.prisma.routine.findMany({
    where: {
      spaceId: sender.spaceId,
      userId: sender.userId,
      botId: { not: sender.botId },
      active: true,
      bot: { userId: sender.userId, archivedAt: null, access: { not: "selected" } },
      subscriptions: { array_contains: [{ kind: "event" }] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      botId: true,
      memberUserId: true,
      name: true,
      prompt: true,
      subscriptions: true,
      modelProvider: true,
      modelId: true,
      thinkingLevel: true,
    },
  });

  const parsedCandidates = rows.flatMap((row) => {
    const parsed = RoutineSubscriptionsSchema.safeParse(row.subscriptions);
    return parsed.success ? [{ ...row, subscriptions: parsed.data }] : [];
  });
  const matched = routinesMatchingSpaceEvent(
    parsedCandidates,
    topic,
    jsonRoutineEvent({ topic, data }),
  );
  if (matched.length === 0) {
    return { ok: true, topic };
  }

  const byBot = new Map<string, typeof matched>();
  for (const routine of matched) {
    const group = byBot.get(routine.botId);
    if (group) group.push(routine);
    else byBot.set(routine.botId, [routine]);
  }

  const eventPayloadPrompt = formatSpaceEventPrompt(topic, sender.botName, data);
  const idempotencyKey = `${input.deliveryKey}:${topic}`;

  for (const [targetBotId, botRoutines] of byBot) {
    const owner = { botId: targetBotId, spaceId: sender.spaceId, userId: sender.userId };
    const chat = await linkedChatThread(deps.prisma, owner);
    if (!chat) continue;

    const deliver = async (threadId: string, memberUserId: string | null) => {
      const eligible = botRoutines.filter(
        (routine) =>
          routine.memberUserId == null ||
          (routine.memberUserId === memberUserId && memberUserId === owner.userId),
      );
      if (eligible.length === 0) return null;

      const clientNonce = inboundDeliveryClientNonce("space_event", targetBotId, idempotencyKey);

      const privateOnly = eligible.some((routine) => routine.memberUserId != null);

      const alreadyLanded = await deps.prisma.message.findFirst({
        where: {
          clientNonce,
          thread: {
            OR: [{ botId: targetBotId }, { memberBotId: targetBotId, memberUserId: sender.userId }],
          },
        },
        select: { id: true },
      });
      if (alreadyLanded) return null;

      return withTransactionRetry(async () => {
        try {
          return await deps.prisma.$transaction(async (tx) => {
            // Keep both access settings stable until the recipient message commits.
            const allowed = await tx.$queryRaw<{ id: string }[]>`
SELECT id FROM bots WHERE "spaceId"=${sender.spaceId}
AND id IN (${sender.botId},${targetBotId}) AND "archivedAt" IS NULL
AND access IS DISTINCT FROM 'selected' ORDER BY id FOR SHARE`;
            if (allowed.length !== 2) return null;
            if (!(await isOwnerChat(tx, { ...owner, threadId, privateOnly }))) {
              throw new OwnerChatMovedError();
            }
            const committed: { runId: string; seq: number }[] = [];
            let root: string | undefined;
            for (const group of groupByRoutineModel(eligible)) {
              const pin = routineRunModelPin(group[0]!);
              const promptText = spaceEventInstructions(group, eventPayloadPrompt);
              const blocks: MessageBlock[] = [
                { kind: "delivery", hop: nextHop },
                { kind: "text", text: promptText },
              ];
              const inbound = await createThreadMessageInTransaction(tx, {
                threadId,
                role: "user",
                blocks,
                clientNonce: root
                  ? deliveryGroupPrefix(root) + (committed.length - 1)
                  : clientNonce,
              });
              root ??= inbound.id;
              const task = await tx.task.create({
                data: {
                  spaceId: sender.spaceId,
                  botId: targetBotId,
                  threadId,
                  userId: sender.userId,
                  status: "queued",
                  prompt: promptText,
                },
              });
              const nextRun = await tx.run.create({
                data: {
                  spaceId: sender.spaceId,
                  botId: targetBotId,
                  threadId,
                  userId: sender.userId,
                  taskId: task.id,
                  status: "queued",
                  trigger: "webhook",
                  sourceMessageId: inbound.id,
                  ...pin,
                },
                select: { id: true },
              });
              await tx.message.update({ where: { id: inbound.id }, data: { runId: nextRun.id } });
              const event = await appendEventInTransaction(tx, {
                spaceId: sender.spaceId,
                threadId,
                botId: targetBotId,
                type: "thread.message.created",
                runId: nextRun.id,
                payload: {
                  messageId: inbound.id,
                  seq: inbound.seq,
                  role: "user",
                  blocks,
                },
              });
              committed.push({ runId: nextRun.id, seq: event.seq });
            }
            return { threadId, committed };
          }, THREAD_LOCK_TRANSACTION_OPTIONS);
        } catch (error) {
          if (isUniqueViolation(error)) return null;
          throw error;
        }
      });
    };

    const delivered = await deliver(chat.id, chat.memberUserId).catch(async (error: unknown) => {
      if (!(error instanceof OwnerChatMovedError)) throw error;
      const moved = await linkedChatThread(deps.prisma, owner);
      if (!moved || moved.id === chat.id) return null;
      return deliver(moved.id, moved.memberUserId);
    });
    if (delivered)
      await Promise.all(
        delivered.committed.flatMap(({ runId, seq }) => [
          bestEffort(
            "notify Space event recipient",
            deps.events.notify(delivered.threadId, seq, runId),
          ),
          wakeRun(deps.jobs, runId),
        ]),
      );
  }

  return { ok: true, topic };
}
