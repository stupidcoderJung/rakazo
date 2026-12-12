import type { TeamExecution, TeamPlan } from "@rakazo/contracts";
import { TeamPlanSchema } from "@rakazo/contracts";
import { pastTeamSteps, WAITING_ON_USER_RUN_STATUSES, WORKING_RUN_STATUSES } from "@rakazo/core";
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

/** The board and private request list must agree even when an old attempt failed. */
export function teamRequestStatus(
  row: {
    id: string;
    plan: unknown;
    stoppedAt: Date | null;
    pausedAt: Date | null;
    needsDecision: boolean;
  },
  steps: { id: string; parentRunId: string | null; status: string }[],
  plan = readTeamPlan(row),
): TeamExecution["status"] {
  const ignored = pastTeamSteps(steps, plan.tasks, true);
  const statuses = steps.filter((s) => !ignored.has(s.id)).map((s) => s.status);
  const waiting = WAITING_ON_USER_RUN_STATUSES.some((s) => statuses.includes(s));
  const working = WORKING_RUN_STATUSES.some((s) => statuses.includes(s));
  const status: TeamExecution["status"] = row.stoppedAt
    ? working || waiting
      ? "stopping"
      : "cancelled"
    : row.pausedAt ||
        row.needsDecision ||
        plan.tasks.some((t) => t.stopped || t.decisionReason || t.choicePending)
      ? "waiting"
      : working
        ? "working"
        : waiting
          ? "waiting"
          : statuses.includes("failed") || !statuses.length
            ? "failed"
            : statuses.includes("cancelled")
              ? "cancelled"
              : plan.tasks.some((t) => !t.acceptedRunId && !t.skipped)
                ? "review"
                : "completed";
  return status;
}
