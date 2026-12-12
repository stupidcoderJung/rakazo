import type { Board, Ticket, TicketComment, TicketPriority, TicketStatus } from "@rakazo/contracts";
import {
  parseTicketRef,
  TicketPrioritySchema,
  TicketStatusSchema,
  ticketRef,
} from "@rakazo/contracts";
import type {
  Board as BoardRow,
  Prisma,
  PrismaClient,
  TicketComment as TicketCommentRow,
  Ticket as TicketRow,
} from "../database/client.js";

import { readTeamPlan, teamRequestStatus } from "../runs/team-plan.js";

/** Only status and completion time are public. The request itself stays in its private thread.
 * Resolve it at read time so restarts and out-of-order events cannot overwrite newer progress. */
export async function teamTicketRows(
  prisma: PrismaClient,
  spaceId: string,
  rows: TicketRow[],
  requester?: string,
) {
  const ids = rows.flatMap((r) => (r.teamExecutionId ? [r.teamExecutionId] : []));
  if (!ids.length) return rows;
  const runs = await prisma.botTeamExecution.findMany({
    where: { spaceId, id: { in: ids } },
    select: {
      id: true,
      userId: true,
      plan: true,
      needsDecision: true,
      pausedAt: true,
      stoppedAt: true,
      steps: {
        select: {
          id: true,
          parentRunId: true,
          run: { select: { status: true, completedAt: true } },
        },
      },
    },
  });
  const byId = new Map(runs.map((run) => [run.id, run]));
  return rows.map((row) => {
    if (!row.teamExecutionId) return row;
    const run = byId.get(row.teamExecutionId);
    if (!run) return { ...row, status: "blocked" };
    const plan = readTeamPlan(run);
    const state = teamRequestStatus(
      run,
      run.steps.map((s) => ({ ...s, status: s.run.status })),
      plan,
    );
    let status: TicketStatus = "blocked";
    let completedAt: Date | null = null;
    if (plan.confirmedAt) {
      status = "done";
      completedAt = new Date(plan.confirmedAt);
    } else if (run.stoppedAt) {
      status = "closed";
      completedAt = run.stoppedAt;
    } else if (state === "completed" && plan.tasks.length === 0) {
      // Simple delegations have no plan to confirm. The lead's answer is final.
      status = "done";
      completedAt = run.steps.reduce<Date | null>(
        (at, { run }) => (run.completedAt && (!at || run.completedAt > at) ? run.completedAt : at),
        null,
      );
    } else if (state === "working") status = "doing";
    else if (state === "review" || state === "completed") status = "review";
    return {
      ...row,
      status,
      completedAt,
      ...(run.userId === requester ? { teamRequestId: run.id } : {}),
    };
  });
}

/** skipDuplicates tolerates concurrent first opens without aborting their transactions. */
export async function ensureBoard(prisma: PrismaClient, spaceId: string): Promise<BoardRow> {
  const existing = await prisma.board.findUnique({ where: { spaceId } });
  if (existing) return existing;
  const space = await prisma.space.findUnique({
    where: { id: spaceId },
    select: { name: true },
  });
  const name = space?.name.trim() || "Board";
  await prisma.board.createMany({ data: [{ spaceId, name }], skipDuplicates: true });
  return prisma.board.findUniqueOrThrow({ where: { spaceId } });
}

export async function listBoards(prisma: PrismaClient, spaceId: string): Promise<BoardRow[]> {
  return prisma.board.findMany({
    where: { spaceId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

/**
 * The board's counter is incremented in the same transaction as the insert, so
 * concurrent creates get distinct ascending numbers.
 */
export async function allocateTicketNumber(
  tx: Pick<Prisma.TransactionClient, "board">,
  boardId: string,
): Promise<number> {
  const incremented = await tx.board.update({
    where: { id: boardId },
    data: { nextNumber: { increment: 1 } },
    select: { nextNumber: true },
  });
  return incremented.nextNumber - 1;
}

export async function findTicket(
  prisma: PrismaClient,
  spaceId: string,
  board: { id: string; ticketPrefix: string },
  input: { id?: string; ref?: string },
): Promise<TicketRow | null> {
  if (input.id) {
    return prisma.ticket.findFirst({
      where: { id: input.id, spaceId, boardId: board.id },
    });
  }
  const parsed = input.ref ? parseTicketRef(input.ref, board.ticketPrefix) : null;
  if (!parsed) return null;
  return prisma.ticket.findFirst({
    where: { number: parsed.number, spaceId, boardId: board.id },
  });
}

export function toBoardDto(row: BoardRow): Board {
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    ticketPrefix: row.ticketPrefix,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Unknown or legacy status strings fall back to `todo`, so an old row still renders. */
export function coerceTicketStatus(value: string): TicketStatus {
  const parsed = TicketStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : "todo";
}

/** Legacy free-text priorities fall back to `normal` so old rows keep rendering. */
function coerceTicketPriority(value: string | null | undefined): TicketPriority {
  const parsed = TicketPrioritySchema.safeParse(typeof value === "string" ? value.trim() : value);
  return parsed.success ? parsed.data : "normal";
}

export function toTicketDto(
  row: TicketRow & { teamRequestId?: string },
  ticketPrefix: string,
): Ticket {
  return {
    id: row.id,
    boardId: row.boardId,
    spaceId: row.spaceId,
    number: row.number,
    ref: ticketRef(ticketPrefix, row.number),
    title: row.title,
    description: row.description,
    status: coerceTicketStatus(row.status),
    priority: coerceTicketPriority(row.priority),
    assigneeBotId: row.assigneeBotId,
    ...(row.teamExecutionId ? { teamManaged: true, teamRequestId: row.teamRequestId } : {}),
    createdByBotId: row.createdByBotId,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

export async function listTicketComments(
  prisma: Pick<PrismaClient, "ticketComment">,
  spaceId: string,
  ticketId: string,
) {
  return prisma.ticketComment.findMany({
    where: { ticketId, spaceId },
    include: { authorBot: { select: { name: true } }, authorUser: { select: { name: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

export function toTicketCommentDto(
  row: TicketCommentRow & {
    authorBot: { name: string } | null;
    authorUser: { name: string } | null;
  },
): TicketComment {
  return {
    id: row.id,
    ticketId: row.ticketId,
    body: row.body,
    authorBotId: row.authorBotId,
    authorUserId: row.authorUserId,
    authorName: row.authorBot?.name ?? row.authorUser?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
