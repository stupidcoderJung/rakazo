import type { TeamStep } from "@rakazo/contracts";
import { WAITING_ON_USER_RUN_STATUSES, WORKING_RUN_STATUSES } from "../runs/run-state.js";

export type TeamNode = {
  step: TeamStep;
  parentId: string | null;
  level: number;
  messages: TeamStep[];
};

/** A question, its answer and interim updates stay on the task that asked.
 * A result handed back to the lead starts a distinct review turn. */
export function teamGraph(steps: TeamStep[]): TeamNode[] {
  const nodes: TeamNode[] = [];
  const assigned = new Map<string, TeamNode>();
  const byId = new Map(steps.map((step) => [step.id, step]));
  for (const step of steps) {
    const path: TeamStep[] = [];
    const seen = new Set<string>();
    let cursor: TeamStep | undefined = step;
    while (cursor && !assigned.has(cursor.id) && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      path.push(cursor);
      cursor = cursor.parentRunId ? byId.get(cursor.parentRunId) : undefined;
    }
    for (const item of path.reverse()) {
      const parent = item.parentRunId ? assigned.get(item.parentRunId) : undefined;
      const review =
        item.intent === "result" &&
        item.parentRunId &&
        byId.get(item.parentRunId)?.intent === "request";
      if (parent && item.intent !== "request" && !review) {
        parent.messages.push(item);
        assigned.set(item.id, parent);
      } else {
        const node = {
          step: item,
          parentId: parent?.step.id ?? null,
          level: parent ? parent.level + 1 : 0,
          messages: [item],
        };
        assigned.set(item.id, node);
        nodes.push(node);
      }
    }
  }
  return nodes;
}

export function currentTeamStep(node: TeamNode) {
  return (
    node.messages.find((m) => WAITING_ON_USER_RUN_STATUSES.some((s) => s === m.status)) ??
    node.messages.find((m) => WORKING_RUN_STATUSES.some((s) => s === m.status)) ??
    node.messages.find((m) => m.status === "failed") ??
    node.step
  );
}
