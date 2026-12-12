import type { ConnectorTool } from "@rakazo/adapter-kit";
import { TeamPlanChangeSchema } from "@rakazo/contracts";
import { z } from "zod";

const { $schema: _schema, ...plan } = z.toJSONSchema(TeamPlanChangeSchema, { io: "input" });

/** Planning uses the same delegation permission as sending a task to a single bot. */
export function planningTool(tool: ConnectorTool): ConnectorTool {
  if (tool.name !== "message_bot") return tool;
  return {
    ...tool,
    description: `${tool.description} For team work, send only team_plan to append tasks or review results. Use {} for the current plan. Each task needs a unique key, teammate botId, purpose, deliverable, dependsOn keys and requiredTools (built-in tool names). Every task is required until the requester explicitly permits omission for that key. If no member has a required capability, ask the requester for a suitable bot or the missing input. Reviews need key, attempt number and decision accept or revise. For revise, supply a reason. If a result criterion is set, include a boolean outcome in the accept review answering its question from the actual result. Omit the outcome when unknown. For choice and approval criteria never set outcome. The server selects branches and repeats. The server sends ready tasks. Never send them separately.`,
    inputSchema: {
      ...tool.inputSchema,
      properties: { ...(tool.inputSchema.properties as Record<string, unknown>), team_plan: plan },
      required: [],
    },
  };
}
