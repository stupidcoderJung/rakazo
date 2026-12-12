import type { TeamExecution, TeamPartner, TeamPlanTask, TeamStep } from "@rakazo/contracts";
import { WAITING_ON_USER_RUN_STATUSES, WORKING_RUN_STATUSES } from "../runs/run-state.js";
import { pastTeamSteps } from "./team-plan.js";

export type TeamNode = {
  step: TeamStep;
  parentId: string | null;
  level: number;
  messages: TeamStep[];
  inputs: string[];
  task?: TeamPlanTask;
  planned?: boolean;
  partner?: TeamPartner;
};

/** A question, its answer and interim updates stay on the task that asked.
 * A result handed back to the lead starts a distinct review turn. */
export function teamGraph(steps: TeamStep[], tasks: TeamPlanTask[] = []): TeamNode[] {
  const old = pastTeamSteps(steps, tasks);
  steps = steps.filter((s) => !old.has(s.id));
  const nodes: TeamNode[] = [];
  const assigned = new Map<string, TeamNode>();
  const byId = new Map(steps.map((step) => [step.id, step]));
  // Keep intermediate reviews with their input. The lead's final synthesis is a separate turn.
  const required = new Set(tasks.flatMap((task) => task.dependsOn));
  const intermediate = new Set(
    tasks.flatMap((task) =>
      required.has(task.key) ? task.attempts.map((attempt) => attempt.runId) : [],
    ),
  );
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
        !intermediate.has(item.parentRunId) &&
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
          inputs: parent ? [parent.step.id] : [],
        };
        assigned.set(item.id, node);
        nodes.push(node);
      }
    }
  }
  // Tasks not released yet have a saved instruction and no message or result.
  for (const node of nodes) node.messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const root = nodes.find((n) => !n.parentId);
  if (!root || !tasks.length) return nodes;
  const latest = new Map<string, TeamNode>();
  for (const task of tasks) {
    for (const attempt of task.attempts) {
      const assignedNode = assigned.get(attempt.runId);
      if (assignedNode) {
        assignedNode.task = task;
        latest.set(task.key, assignedNode);
      }
    }
    if (task.attempts.length && !task.replacementPending) continue;
    const pending: TeamNode = {
      step: {
        id: `pending.${task.key}`,
        parentRunId: null,
        botId: task.botId,
        status: "queued",
        attempts: 0,
        createdAt: root.step.createdAt,
        startedAt: null,
        completedAt: null,
        sourceMessageId: null,
        replyToMessageId: null,
        instruction: task.purpose,
        result: "",
      },
      task,
      planned: true,
      parentId: null,
      inputs: [],
      level: 0,
      messages: [],
    };
    nodes.push(pending);
    latest.set(task.key, pending);
  }
  for (const node of nodes) {
    if (!node.task) continue;
    const deps = node.task.dependsOn.flatMap((key) => latest.get(key)?.step.id ?? []);
    if (deps.length || node.planned) node.inputs = deps.length ? deps : [root.step.id];
  }
  // A report goes out under the original assignment for idempotency. In the graph
  // it follows the sublead's reviews of all the direct reports that went into it.
  for (const result of nodes) {
    if (result.step.intent !== "result" || !result.step.parentRunId) continue;
    const children = nodes.filter(
      (n) => n.step.parentRunId === result.step.parentRunId && n.step.intent === "request",
    );
    if (!children.length) continue;
    const reviews = nodes.filter(
      (n) =>
        n.step.intent === "result" &&
        n.step.botId === result.step.senderId &&
        children.some((child) => child.step.id === n.step.parentRunId),
    );
    if (reviews.length === children.length) {
      result.inputs = reviews.map((n) => n.step.id);
      result.parentId = reviews.at(-1)!.step.id;
    }
  }
  // The server checked the plan. Keep a bounded walk for a graph with deleted messages.
  const positions = new Map(nodes.map((n) => [n.step.id, n]));
  const visited = new Set<TeamNode>();
  function depth(node: TeamNode): number {
    if (visited.has(node)) return node.level;
    visited.add(node);
    node.level = Math.max(
      0,
      ...node.inputs.map((key) => {
        const parent = positions.get(key);
        return parent ? 1 + depth(parent) : 0;
      }),
    );
    return node.level;
  }
  for (const node of nodes) depth(node);
  return nodes.sort((a, b) => a.level - b.level);
}

export function currentTeamStep(node: TeamNode) {
  return (
    node.messages.find((m) => WAITING_ON_USER_RUN_STATUSES.some((s) => s === m.status)) ??
    node.messages.find((m) => WORKING_RUN_STATUSES.some((s) => s === m.status)) ??
    node.messages.find((m) => m.status === "failed") ??
    node.step
  );
}

/** A dependency carries exactly the excerpt embedded in the new assignment. A direct
 * exchange carries only deliveries between its two endpoints, never the bot's other output. */
export function teamTransfers(source: TeamNode, target: TeamNode) {
  const from = source.step.botId;
  const to = target.step.botId;
  if (!target.inputs.includes(source.step.id)) return [];
  const key = source.task?.key;
  const step = target.step;
  if (key && target.task?.dependsOn.includes(key)) {
    if (!step.sourceMessageId || !source.task?.acceptedRunId) return [];
    const slice = target.task.attempts
      .find((a) => a.runId === step.id)
      ?.inputs?.find((i) => i.key === key);
    if (!slice || slice.end <= slice.start || slice.end > step.instruction.length) return [];
    return [
      {
        from,
        to,
        id: step.sourceMessageId,
        at: step.receivedAt ?? step.createdAt,
        text: step.instruction.slice(slice.start, slice.end),
        files: [] as NonNullable<TeamStep["files"]>,
      },
    ];
  }
  if (target.parentId !== source.step.id) return [];
  return target.messages
    .flatMap((s) => {
      if (
        !s.sourceMessageId ||
        !s.senderId ||
        !((s.senderId === from && s.botId === to) || (s.senderId === to && s.botId === from))
      )
        return [];
      return [
        {
          id: s.sourceMessageId,
          from: s.senderId,
          to: s.botId,
          at: s.receivedAt ?? s.createdAt,
          text: s.instruction,
          files: s.receivedFiles ?? [],
        },
      ];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** One child execution per real assignment, rooted at the receiving lead's run.
 * The caller's review belongs to the parent. A direct link opens its own branch. */
export function requestGraph(run: TeamExecution, selected?: string) {
  if (!run.partners?.length) return teamGraph(run.steps, run.tasks);
  const steps = new Map(run.steps.map((s) => [s.id, s]));
  const roots = new Map<string, TeamPartner>();
  for (const partner of run.partners) {
    const members = new Set(partner.memberIds);
    const assignments = run.steps.filter(
      (step) =>
        step.intent === "request" &&
        step.botId === partner.leadId &&
        step.senderId === run.roster.members[0]?.botId,
    );
    for (const root of assignments) {
      roots.set(root.id, partner);
      const children = new Set([root.id]);
      for (let i = 0; i < run.steps.length; i++) {
        const size = children.size;
        for (const step of run.steps)
          if (step.parentRunId && children.has(step.parentRunId) && members.has(step.botId))
            children.add(step.id);
        if (children.size === size) break;
      }
      if (selected && children.has(selected)) continue;
      const branch = run.steps.filter((s) => children.has(s.id));
      const active = currentTeamStep({
        step: root,
        messages: branch,
        inputs: [],
        level: 0,
        parentId: root.parentRunId,
      });
      for (const id of children) if (id !== root.id) steps.delete(id);
      if (active !== root) steps.set(root.id, { ...root, status: active.status });
    }
  }
  const nodes = teamGraph([...steps.values()], run.tasks);
  for (const n of nodes) n.partner = roots.get(n.step.id);
  return nodes;
}
