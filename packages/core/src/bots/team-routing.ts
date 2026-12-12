import type { TeamFlowTask, TeamPlanTask } from "@rakazo/contracts";
import { TEAM_ASSIGNMENT_LIMIT } from "@rakazo/contracts";

/** Return all tasks reachable from start that feed the exit, including both ends. */
export function repeatGroup<T extends TeamFlowTask>(tasks: T[], exit: T) {
  const start = exit.criterion?.repeatFrom;
  if (!start) return [];
  const from = new Set([start]);
  const to = new Set([exit.key]);
  for (let i = 0; i < tasks.length; i++) {
    const size = from.size + to.size;
    for (const t of tasks) {
      if (t.dependsOn.some((k) => from.has(k))) from.add(t.key);
      if (to.has(t.key)) for (const key of t.dependsOn) to.add(key);
    }
    if (size === from.size + to.size) break;
  }
  return tasks.filter((t) => from.has(t.key) && to.has(t.key));
}

export function flowRoutingProblem(tasks: TeamFlowTask[]) {
  let assignments = tasks.length;
  const repeated = new Set<string>();
  for (const task of tasks) {
    const { key, criterion, when } = task;
    if (
      when &&
      (!task.dependsOn.includes(when.key) || !tasks.find((t) => t.key === when.key)?.criterion)
    )
      return { key, error: "Choose a condition on a prerequisite." };
    if (!criterion) continue;
    if (!criterion.question.trim()) return { key, error: "Enter a condition." };
    const branches = tasks.filter((t) => t.when?.key === key);
    if (!criterion.repeatFrom) {
      if (
        criterion.limit ||
        !branches.some((t) => t.when?.yes) ||
        !branches.some((t) => !t.when?.yes)
      )
        return { key, error: "Connect both Yes and No paths." };
      continue;
    }
    const limit = criterion.limit;
    const group = repeatGroup(tasks, task);
    if (
      !group.length ||
      !group.some((t) => t.key === criterion.repeatFrom) ||
      !limit ||
      limit < 2 ||
      limit > 5 ||
      branches.length
    )
      return { key, error: "Choose a preceding task and a repeat limit." };
    for (const member of group) {
      if (member.when || repeated.has(member.key) || (member !== task && member.criterion))
        return { key: member.key, error: "Keep conditions and repeat groups separate." };
      if (
        member !== task &&
        tasks.some((t) => !group.includes(t) && t.dependsOn.includes(member.key))
      )
        return { key: member.key, error: "Connect later tasks to the last repeated task." };
      repeated.add(member.key);
    }
    assignments += group.length * (limit - 1);
    if (assignments > TEAM_ASSIGNMENT_LIMIT)
      return { key, error: "Reduce repeats to fit the assignment limit." };
  }
}

export function routeTeamTasks(tasks: TeamPlanTask[]) {
  for (const task of tasks) {
    const criterion = task.criterion;
    if (!criterion) continue;
    const group = repeatGroup(tasks, task);
    for (const item of group) item.round ??= 1;
    if (!task.acceptedRunId || task.exhausted) continue;
    if (task.outcome === undefined) {
      delete task.acceptedRunId;
      task.choicePending = true;
      continue;
    }
    const last = task.attempts.at(-1);
    if (last) task.attempts[task.attempts.length - 1] = { ...last, outcome: task.outcome };
    if (!criterion.repeatFrom || task.outcome) continue;
    const round = task.round ?? 1;
    if (round >= (criterion.limit ?? 1)) {
      delete task.acceptedRunId;
      task.exhausted = true;
      task.decisionReason = criterion.question;
      continue;
    }
    for (const member of group) {
      if (member.skipped) continue;
      delete member.outcome;
      delete member.acceptedRunId;
      member.replacementPending = true;
      member.round = round + 1;
    }
  }
  // A join only disappears if every input belongs to an unselected branch.
  // An explicit requester omission is different, it can release its dependants.
  for (let i = 0; i < tasks.length; i++) {
    let changed = false;
    for (const task of tasks) {
      if (task.skipped || task.acceptedRunId) continue;
      const parent = task.when && tasks.find((t) => t.key === task.when?.key);
      const excluded =
        parent && (parent.skipped || (parent.acceptedRunId && parent.outcome !== task.when?.yes));
      if (
        excluded ||
        (task.dependsOn.length &&
          task.dependsOn.every((k) => tasks.find((t) => t.key === k)?.pathSkipped))
      ) {
        task.pathSkipped = true;
        task.skipped = true;
        delete task.paused;
        delete task.stopped;
        delete task.replacementPending;
        changed = true;
      }
    }
    if (!changed) break;
  }
}
