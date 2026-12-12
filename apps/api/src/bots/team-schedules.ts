import { readTeamSchedule, validateSchedule } from "@rakazo/adapters";
import type { Actor, TeamRoutine, TeamScheduleEdit } from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { Prisma, readJsonColumn, withTransactionRetry } from "@rakazo/db";

const mine = ({ userId, spaceId }: Actor) => ({
  userId,
  spaceId,
  OR: [{ memberUserId: null }, { memberUserId: userId }],
});
export async function teamSchedules(
  db: PrismaClient,
  actor: Actor,
  teamId: string,
): Promise<TeamRoutine[]> {
  const team = await db.botTeam.findFirst({ where: { id: teamId, spaceId: actor.spaceId } });
  if (!team) throw new ClientError("NOT_FOUND", "Team not found.");
  const lead = readJsonColumn(
    BotTeamDefinitionSchema,
    team.definition,
    { table: "bot_teams", column: "definition", id: team.id },
    "reject",
  ).members[0]!;
  const rows = await db.routine.findMany({
    where: mine(actor),
    select: {
      id: true,
      botId: true,
      name: true,
      timezone: true,
      crons: true,
      active: true,
      watch: true,
      updatedAt: true,
      teamSchedule: true,
      computerPromptHash: true,
      thread: { select: { groupId: true } },
    },
    orderBy: { name: "asc" },
  });
  return rows.flatMap(
    ({ botId, thread, computerPromptHash, teamSchedule, watch, updatedAt, ...r }) => {
      const schedule = readTeamSchedule(teamSchedule, actor.userId);
      if (
        schedule
          ? schedule.teamId !== teamId
          : botId !== lead.botId ||
            thread?.groupId ||
            computerPromptHash ||
            (!r.crons.length && !watch)
      )
        return [];
      return [{ ...r, watch: !!watch, schedule, updatedAt: updatedAt.toISOString() }];
    },
  );
}
export function saveTeamSchedule(db: PrismaClient, actor: Actor, input: TeamScheduleEdit) {
  return withTransactionRetry(() =>
    db.$transaction(async (tx) => {
      const { schedule, routineId } = input;
      const where = { ...mine(actor), id: routineId, updatedAt: new Date(input.updatedAt) };
      const current = await tx.routine.findFirst({ where });
      if (!current) throw new ClientError("CONFLICT", "Review the current routine.");
      if (schedule) await validateSchedule(tx, current, schedule);
      const updated = await tx.routine.updateMany({
        where,
        data: { teamSchedule: schedule ? { ...schedule, ownerId: actor.userId } : Prisma.DbNull },
      });
      if (!updated.count) throw new ClientError("CONFLICT", "Review the current routine.");
    }),
  );
}
