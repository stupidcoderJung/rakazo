import type { BotTeamDefinition, TeamPlan, TeamPlanChange, TeamPlanTask } from "@rakazo/contracts";
import { TEAM_ASSIGNMENT_LIMIT, TEAM_REVISION_LIMIT } from "@rakazo/contracts";

function planProblem(team: BotTeamDefinition, tasks: TeamPlanTask[]) {
  if (tasks.length > TEAM_ASSIGNMENT_LIMIT) return "The plan has too many tasks.";
  const members = new Set(team.members.slice(1).map((m) => m.botId));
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
) {
  const tasks: TeamPlanTask[] = [
    ...current.tasks.map((t) => ({ ...t, attempts: [...t.attempts] })),
    ...change.tasks.map((task) => ({ ...task, attempts: [] })),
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
      item.acceptedRunId ||
      revisions.has(item.key) ||
      item.attempts.length !== review.attempt ||
      !runId ||
      !results.has(runId)
    )
      return {
        error: `No current completed result for ${review.key} attempt ${review.attempt}.`,
      } as const;
    if (review.decision === "accept") item.acceptedRunId = runId;
    else {
      if (!review.reason) return { error: `Give the revision reason for ${review.key}.` } as const;
      if (review.attempt > TEAM_REVISION_LIMIT)
        return { error: `Revision limit for ${review.key}. Ask the requester to decide.` } as const;
      revisions.set(item.key, review.reason);
    }
  }
  const ready = tasks.filter(
    (t) =>
      revisions.has(t.key) ||
      (!t.attempts.length &&
        !t.skipped &&
        t.dependsOn.every((key) => {
          const parent = tasks.find((task) => task.key === key);
          return parent?.acceptedRunId || parent?.skipped;
        })),
  );
  return { tasks, ready, revisions } as const;
}
