import type {
  BotTeamDefinition,
  TeamExecution,
  TeamOperation,
  TeamPlan,
  TeamPlanChange,
  TeamPlanTask,
} from "@rakazo/contracts";
import { TEAM_ASSIGNMENT_LIMIT, TEAM_REVISION_LIMIT, TeamBudget } from "@rakazo/contracts";

import { directReports } from "./team-roster.js";
import { routeTeamTasks } from "./team-routing.js";

function planProblem(team: BotTeamDefinition, tasks: TeamPlanTask[]) {
  if (tasks.length > TEAM_ASSIGNMENT_LIMIT) return "The plan has too many tasks.";
  const members = new Set(directReports(team).map((m) => m.botId));
  const byKey = new Map<string, TeamPlanTask>();
  for (const item of tasks) {
    if (!members.has(item.botId)) return `Choose a teammate for ${item.key}.`;
    if (byKey.has(item.key)) return `Task ${item.key} already exists.`;
    if (new Set(item.dependsOn).size !== item.dependsOn.length)
      return `Duplicate prerequisite of ${item.key}.`;
    byKey.set(item.key, item);
  }
  const visited = new Set<string>();
  function visit(key: string, path: string[]): string | undefined {
    if (visited.has(key)) return;
    if (path.includes(key)) return `Cycle: ${[...path.slice(path.indexOf(key)), key].join(" → ")}.`;
    const item = byKey.get(key);
    if (!item) return `Unknown prerequisite ${key} of ${path.at(-1)}.`;
    for (const parent of item.dependsOn) {
      const problem = visit(parent, [...path, key]);
      if (problem) return problem;
    }
    visited.add(key);
  }
  for (const key of byKey.keys()) {
    const problem = visit(key, []);
    if (problem) return problem;
  }
}

/** Only a review of the exact current attempt can release its dependants. */
export function changeTeamPlan(
  current: TeamPlan,
  team: BotTeamDefinition,
  change: TeamPlanChange,
  results: ReadonlyMap<string, string>,
  approvals: ReadonlyMap<string, boolean> = new Map(),
) {
  const tasks: TeamPlanTask[] = [
    ...current.tasks.map((t) => ({ ...t, attempts: [...t.attempts] })),
    ...change.tasks.map((task) => ({ ...task, required: true, attempts: [] })),
  ];
  const problem = planProblem(team, tasks);
  if (problem) return { error: problem } as const;
  const revisions = new Map<string, string>();
  for (const review of change.reviews) {
    const item = tasks.find((t) => t.key === review.key);
    const runId = item?.attempts.at(-1)?.runId;
    if (
      !item ||
      item.skipped ||
      item.stopped ||
      item.replacementPending ||
      item.choicePending ||
      item.decisionReason ||
      item.acceptedRunId ||
      revisions.has(item.key) ||
      item.attempts.length !== review.attempt ||
      !runId ||
      !results.has(runId)
    )
      return {
        error: `No current completed result for ${review.key} attempt ${review.attempt}.`,
      } as const;
    if (
      review.outcome !== undefined &&
      (item.criterion?.kind !== "result" || review.decision !== "accept")
    )
      return { error: "Only structured result conditions take a review outcome." } as const;
    if (review.decision === "accept") {
      item.acceptedRunId = runId;
      if (item.criterion?.kind === "result") item.outcome = review.outcome;
      if (item.criterion?.kind === "approval") item.outcome = approvals.get(runId);
    } else {
      if (item.criterion?.repeatFrom)
        return { error: "Use the repeat condition to review this task." } as const;
      if (!review.reason) return { error: `Give the revision reason for ${review.key}.` } as const;
      if (review.attempt > TEAM_REVISION_LIMIT) {
        item.decisionReason = review.reason;
        continue;
      }
      revisions.set(item.key, review.reason);
    }
  }
  routeTeamTasks(tasks);
  const ready = tasks.filter(
    (t) =>
      revisions.has(t.key) ||
      ((!t.attempts.length || t.replacementPending) &&
        !t.stopped &&
        !t.skipped &&
        t.dependsOn.every((key) => {
          const parent = tasks.find((task) => task.key === key);
          return !parent?.paused && (parent?.acceptedRunId || parent?.skipped);
        })),
  );
  return { tasks, ready, revisions } as const;
}

export function teamRevision(plan: TeamPlan) {
  return plan.applied.length + (plan.decisions?.length ?? 0);
}

/** Descendants may be listed before their parents. Preserve the saved display order. */
export function dependentTasks(tasks: TeamPlanTask[], key: string) {
  const seen = new Set([key]);
  for (let i = 0; i < tasks.length; i++) {
    const size = seen.size;
    for (const task of tasks)
      if (task.dependsOn.some((parent) => seen.has(parent))) seen.add(task.key);
    if (seen.size === size) break;
  }
  return tasks.filter((task) => task.key !== key && seen.has(task.key));
}

/** Ignore replaced attempts and their replies, including late results. A new assignment starts its own branch. */
export function pastTeamSteps(
  steps: { id: string; parentRunId: string | null }[],
  tasks: TeamPlanTask[],
  includeStopped = false,
) {
  const ids = new Set(
    tasks.flatMap((t) =>
      t.attempts
        .slice(
          0,
          t.replacementPending || (includeStopped && (t.skipped || t.stopped)) ? undefined : -1,
        )
        .map((a) => a.runId),
    ),
  );
  return relatedTeamSteps(steps, tasks, ids);
}

/** Follow replies but stop at another assignment, even when it was released during review. */
export function relatedTeamSteps(
  steps: { id: string; parentRunId: string | null }[],
  tasks: TeamPlanTask[],
  ids: Set<string>,
) {
  const assignments = new Set(tasks.flatMap((t) => t.attempts.map((a) => a.runId)));
  for (let i = 0; i < steps.length; i++) {
    const size = ids.size;
    for (const step of steps)
      if (step.parentRunId && ids.has(step.parentRunId) && !assignments.has(step.id))
        ids.add(step.id);
    if (ids.size === size) break;
  }
  return ids;
}

export function taskOptions(run: TeamExecution, task: TeamPlanTask) {
  const actions: Exclude<TeamOperation["action"], "budget" | "confirm">[] = [];
  if (run.confirmedAt || task.skipped || run.status === "stopping" || run.status === "cancelled")
    return actions;
  const current = run.steps.find((s) => s.id === task.attempts.at(-1)?.runId);
  if (run.pausedAt) return actions;
  if (task.paused) {
    actions.push("resume");
    if (!task.acceptedRunId && !task.choicePending && !task.exhausted) actions.push("stop");
    return actions;
  }
  if (task.choicePending) return actions;
  if (!task.stopped && !task.acceptedRunId && !task.decisionReason && current?.status !== "failed")
    actions.push("pause", "stop");
  if (current?.outcomeUnknown) return actions;
  if (task.exhausted) {
    if (!task.acceptedRunId) actions.push("accept", "skip");
    return actions;
  }
  if (task.decisionReason) actions.push("accept");
  if (!task.acceptedRunId) actions.push("skip");
  if (task.stopped || current?.status === "failed" || current?.status === "cancelled")
    actions.push("retry");
  if (!run.steps.some((s) => s.completedEffects && task.attempts.some((a) => a.runId === s.id)))
    actions.push("change");
  return actions;
}

/** Empty removes the optional ceiling. An invalid edit must never silently remove it. */
export function teamBudgetCents(value: string): number | null | undefined {
  const amount = value.trim();
  if (!amount) return null;
  const match = /^([0-9]+)(?:[.,]([0-9]{1,2}))?$/.exec(amount);
  if (!match) return undefined;
  return TeamBudget.safeParse(Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")))
    .data;
}
