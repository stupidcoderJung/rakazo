import type { BotTeamDefinition } from "@rakazo/contracts";
import { disabledBuiltinToolSet, TeamFlowDraft } from "@rakazo/contracts";
import { ClientError, checkTeamFlow } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";

type Stored = { id: string; plan: unknown };
export function readWorkflow(row: Stored) {
  return readJsonColumn(
    TeamFlowDraft,
    row.plan,
    { table: "bot_team_flows", column: "plan", id: row.id },
    "reject",
  );
}
const unavailable = () => new ClientError("NOT_FOUND", "Workflow unavailable.");

export async function validateWorkflow(
  tx: Prisma.TransactionClient,
  spaceId: string,
  definition: BotTeamDefinition,
  draft: TeamFlowDraft,
) {
  const checked = checkTeamFlow(draft, definition);
  if (!checked.tasks)
    throw new ClientError("BAD_REQUEST", [checked.key, checked.error].filter(Boolean).join(" "));
  await checkWorkflowTools(tx, spaceId, definition, checked.tasks);
  return checked.tasks;
}

export async function checkWorkflowTools(
  tx: Prisma.TransactionClient,
  spaceId: string,
  definition: BotTeamDefinition,
  tasks: TeamFlowDraft["tasks"],
) {
  const bots = await tx.bot.findMany({
    where: { spaceId, archivedAt: null, id: { in: definition.members.map((m) => m.botId) } },
    select: { id: true, disabledBuiltinTools: true },
  });
  if (bots.length !== definition.members.length)
    throw new ClientError("BAD_REQUEST", "Choose active bots from this space.");
  const leads = new Set([
    definition.members[0]!.botId,
    ...definition.members.map((m) => m.managerId).filter(Boolean),
  ]);
  if (
    bots.some(
      (bot) =>
        leads.has(bot.id) && disabledBuiltinToolSet(bot.disabledBuiltinTools).has("message_bot"),
    )
  )
    throw new ClientError("BAD_REQUEST", "The lead cannot delegate.");
  for (const task of tasks) {
    const bot = bots.find((b) => b.id === task.botId);
    if (
      !bot ||
      task.requiredTools.some((t) => disabledBuiltinToolSet(bot.disabledBuiltinTools).has(t))
    )
      throw new ClientError("BAD_REQUEST", `Check the assignee and tools for ${task.key}.`);
  }
}

export async function pinnedWorkflow(
  tx: Prisma.TransactionClient,
  spaceId: string,
  teamId: string,
  definition: BotTeamDefinition,
  version: number,
) {
  const row = await tx.botTeamFlow.findFirst({ where: { spaceId, teamId, version } });
  if (!row || version < 1) throw unavailable();
  return validateWorkflow(tx, spaceId, definition, readWorkflow(row));
}
