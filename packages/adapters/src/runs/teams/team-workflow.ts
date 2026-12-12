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
  const bots = await tx.bot.findMany({
    where: { spaceId, archivedAt: null, id: { in: definition.members.map((m) => m.botId) } },
    select: { id: true, disabledBuiltinTools: true },
  });
  const lead = bots.find((b) => b.id === definition.members[0]?.botId);
  if (!lead || disabledBuiltinToolSet(lead.disabledBuiltinTools).has("message_bot"))
    throw new ClientError("BAD_REQUEST", "The lead cannot delegate.");
  for (const task of checked.tasks) {
    const bot = bots.find((b) => b.id === task.botId);
    if (
      !bot ||
      task.requiredTools.some((t) => disabledBuiltinToolSet(bot.disabledBuiltinTools).has(t))
    )
      throw new ClientError("BAD_REQUEST", `Check the assignee and tools for ${task.key}.`);
  }
  return checked.tasks;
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
