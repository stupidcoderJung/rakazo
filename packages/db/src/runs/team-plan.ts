import type { TeamPlan } from "@rakazo/contracts";
import { TeamPlanSchema } from "@rakazo/contracts";
import { readJsonColumn } from "../database/json-column.js";

export function readTeamPlan(row: { id: string; plan: unknown }): TeamPlan {
  return row.plan === null
    ? { tasks: [], applied: [] }
    : readJsonColumn(
        TeamPlanSchema,
        row.plan,
        { table: "bot_team_executions", column: "plan", id: row.id },
        "reject",
      );
}
