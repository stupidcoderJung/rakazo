import type {
  BotTeamDefinition,
  TeamFlowDraft,
  TeamFlowTask,
  TeamPlanTask,
} from "@rakazo/contracts";
import { isBuiltinToolName, TeamPlanChangeSchema } from "@rakazo/contracts";
import { changeTeamPlan } from "./team-plan.js";
import { directReports } from "./team-roster.js";
import { flowRoutingProblem } from "./team-routing.js";

/** Import topology only. Instructions, results, approvals, private files and account data stay behind. */
export function flowStructure(tasks: TeamPlanTask[], team: BotTeamDefinition): TeamFlowDraft {
  return {
    tasks: tasks.map(({ key, dependsOn, botId, requiredTools }) => ({
      key,
      dependsOn: [...dependsOn],
      botId: directReports(team).some((m) => m.botId === botId) ? botId : "",
      purpose: "",
      deliverable: "",
      requiredTools: [...requiredTools],
    })),
  };
}
export function addFlowTask(draft: TeamFlowDraft): TeamFlowDraft {
  let i = 1;
  while (draft.tasks.some((t) => t.key === `step${i}`)) i++;
  return {
    tasks: [
      ...draft.tasks,
      {
        key: `step${i}`,
        purpose: "",
        deliverable: "",
        botId: "",
        dependsOn: [],
        requiredTools: [],
      },
    ],
  };
}
export function removeFlowTask(draft: TeamFlowDraft, key: string): TeamFlowDraft {
  return {
    tasks: draft.tasks
      .filter((t) => t.key !== key)
      .map((t) => ({
        ...t,
        dependsOn: t.dependsOn.filter((x) => x !== key),
        when: t.when?.key === key ? undefined : t.when,
        criterion:
          t.criterion?.repeatFrom === key
            ? { ...t.criterion, repeatFrom: undefined, limit: undefined }
            : t.criterion,
      })),
  };
}
export function updateFlowTask(
  draft: TeamFlowDraft,
  key: string,
  change: Partial<Omit<TeamFlowTask, "key">>,
): TeamFlowDraft {
  return { tasks: draft.tasks.map((t) => (t.key === key ? { ...t, ...change } : t)) };
}
export function flowDependencies(task: TeamFlowTask, key: string) {
  return task.dependsOn.includes(key)
    ? task.dependsOn.filter((k) => k !== key)
    : [...task.dependsOn, key];
}

export function checkTeamFlow(draft: TeamFlowDraft, team: BotTeamDefinition) {
  if (!draft.tasks.length) return { error: "Add a task.", key: "" } as const;
  for (const item of draft.tasks) {
    if (!directReports(team).some((m) => m.botId === item.botId))
      return { key: item.key, error: "Choose a teammate." } as const;
    if (!item.purpose.trim() || !item.deliverable.trim())
      return { key: item.key, error: "Enter instructions and a deliverable." } as const;
    if (item.requiredTools.some((t) => !isBuiltinToolName(t)))
      return { key: item.key, error: "Unknown tool." } as const;
  }
  const routing = flowRoutingProblem(draft.tasks);
  if (routing) return routing;
  const change = TeamPlanChangeSchema.safeParse({
    tasks: draft.tasks.map(({ criterion: _c, when: _w, ...task }) => task),
  });
  if (!change.success) return { key: "", error: "Check the workflow tasks." } as const;
  const plan = changeTeamPlan({ tasks: [], applied: [] }, team, change.data, new Map());
  if (!plan.tasks)
    return {
      key: draft.tasks.find((t) => plan.error.includes(t.key))?.key ?? "",
      error: plan.error,
    } as const;
  const tasks = plan.tasks.map((task, index) => ({
    ...task,
    criterion: draft.tasks[index]?.criterion,
    when: draft.tasks[index]?.when,
  }));
  return { tasks } as const;
}
