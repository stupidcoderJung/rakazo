import type { TeamPartner } from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { teamManager } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { readJsonColumn, readTeamPlan } from "@rakazo/db";
import type { RunTeamStep } from "./team-delivery.js";

export async function partnerAvailable(
  db: Pick<Prisma.TransactionClient, "botTeam">,
  spaceId: string,
  partner: TeamPartner,
) {
  return !!(await db.botTeam.findFirst({
    where: { id: partner.id, spaceId, version: partner.version, archivedAt: null },
    select: { id: true },
  }));
}

export function partnerFor(step: RunTeamStep | undefined, botId: string) {
  const execution = step?.execution;
  if (execution?.plan)
    return readTeamPlan(execution).partners?.find((p) => p.memberIds.includes(botId));
}

export async function blockedTeamCycle(
  db: PrismaClient,
  run: { id: string; botId: string; spaceId: string; userId: string; teamStep?: RunTeamStep },
  target: string,
) {
  const execution = run.teamStep?.execution;
  if (!execution || !partnerFor(run.teamStep, run.botId)) return false;
  const team = readJsonColumn(
    BotTeamDefinitionSchema,
    execution.definition,
    { table: "bot_team_executions", column: "definition", id: execution.id },
    "reject",
  );
  let parent = run.botId;
  while (parent && parent !== target) parent = teamManager(team, parent) ?? "";
  if (!parent) return false;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bot_team_executions WHERE id=${execution.id} AND "spaceId"=${run.spaceId} AND "userId"=${run.userId} FOR UPDATE`;
    const current = await tx.botTeamExecution.findFirst({
      where: {
        id: execution.id,
        userId: run.userId,
        spaceId: run.spaceId,
        stoppedAt: null,
        steps: { some: { id: run.id, run: { status: "running" } } },
      },
    });
    if (!current) return;
    const plan = readTeamPlan(current);
    if (!plan.confirmedAt && !plan.cycleBlocked)
      await tx.botTeamExecution.update({
        where: { id: current.id },
        data: { plan: { ...plan, cycleBlocked: true } },
        select: { id: true },
      });
  });
  return true;
}
