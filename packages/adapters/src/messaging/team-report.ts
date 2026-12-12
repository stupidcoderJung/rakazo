import { directReports, selectableMessageText } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import type { RunTeamStep } from "./team-delivery.js";
import { executionRoster } from "./team-delivery.js";

type Turn = { id: string; spaceId: string; userId: string; botId: string; teamStep?: RunTeamStep };
/**
 * A sublead may send several requests on the initial turn. The last completed
 * review answers the original assignment, once. A reviewer racing the initial
 * turn and the outcome reconciler use the same original delivery key.
 */
export async function subleadReport(db: PrismaClient, turn: Turn) {
  const execution = turn.teamStep?.execution;
  if (!execution) return;
  const team = executionRoster(execution);
  if (turn.botId === team.members[0]?.botId || !directReports(team, turn.botId).length) return;
  const steps = await db.botTeamStep.findMany({
    where: { executionId: execution.id, run: { spaceId: turn.spaceId, userId: turn.userId } },
    select: {
      id: true,
      parentRunId: true,
      run: {
        select: {
          id: true,
          spaceId: true,
          userId: true,
          botId: true,
          threadId: true,
          status: true,
          sourceMessageId: true,
          sourceMessage: { select: { id: true, blocks: true } },
        },
      },
    },
  });
  const rows = steps.map((step) => ({
    ...step,
    source: step.run.sourceMessage
      ? storedMessageBlocks(step.run.sourceMessage).find((b) => b.kind === "bot_message_received")
      : undefined,
  }));
  const current = rows.find((r) => r.id === turn.id);
  if (!current) return;
  const report =
    current.source?.intent === "result"
      ? rows.find((r) => r.id === current.parentRunId)
      : undefined;
  const assignment = report ? rows.find((r) => r.id === report.parentRunId) : current;
  if (assignment?.source?.intent !== "request" || assignment.run.botId !== turn.botId) return;
  const work = rows.filter(
    (r) => r.parentRunId === assignment.id && r.source?.intent === "request",
  );
  if (!work.length) return;
  if (assignment.run.status !== "completed") return "wait";
  const replies = work.map((child) =>
    rows.find(
      (r) =>
        r.parentRunId === child.id &&
        r.run.botId === turn.botId &&
        r.source?.intent === "result" &&
        r.source.fromBotId === child.run.botId,
    ),
  );
  if (replies.some((r) => r?.run.status !== "completed")) return "wait";
  // Use only reviews in this branch. Never include unrelated private chat turns.
  const summaries = await db.message.findMany({
    where: {
      threadId: assignment.run.threadId,
      role: "bot",
      runId: { in: replies.flatMap((r) => (r ? [r.id] : [])) },
    },
    orderBy: { seq: "asc" },
    select: { id: true, blocks: true, runId: true },
  });
  const parts = replies.map(
    (reply) =>
      summaries
        .filter((m) => m.runId === reply?.id)
        .map((m) => selectableMessageText({ blocks: storedMessageBlocks(m) }))
        .filter(Boolean)
        .join("\n") || reply?.source?.text,
  );
  const text = parts.filter(Boolean).join("\n\n");
  if (!text) return "wait";
  return { run: { ...assignment.run, teamStep: { execution } }, text };
}
