import type { BotTeamDefinition, TeamFlowDraft, TeamTemplate } from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";

const slot = (index: number) => `role${index + 1}`;

/** Re-key every edge. Task keys and route questions can contain project-specific text. */
export function teamTemplate(
  team: BotTeamDefinition,
  workflow?: TeamFlowDraft,
): TeamTemplate | undefined {
  const position = (id: string) => team.members.findIndex((m) => m.botId === id);
  const tasks = workflow?.tasks ?? [];
  const step = (key: string) => `step${1 + tasks.findIndex((t) => t.key === key)}`;
  if (tasks.some((t) => position(t.botId) < 1 || team.members[position(t.botId)]?.managerId))
    return;
  return {
    roles: team.members.map(({ role, managerId }) => ({
      role,
      manager: managerId ? position(managerId) : undefined,
    })),
    peers: team.peerLinks.map(([a, b]) => [position(a), position(b)]),
    flow: {
      tasks: tasks.map(({ key, botId, dependsOn, requiredTools, criterion, when }) => ({
        key: step(key),
        botId: slot(position(botId)),
        dependsOn: dependsOn.map(step),
        requiredTools: [...requiredTools],
        purpose: "",
        deliverable: "",
        criterion: criterion
          ? {
              kind: criterion.kind,
              question: "",
              repeatFrom: criterion.repeatFrom ? step(criterion.repeatFrom) : undefined,
              limit: criterion.limit,
            }
          : undefined,
        when: when ? { key: step(when.key), yes: when.yes } : undefined,
      })),
    },
  };
}

export function templateRole(template: TeamTemplate, id: string) {
  return template.roles.findIndex((_, i) => slot(i) === id);
}

export function instantiateTeam(template: TeamTemplate, name: string, botIds: string[]) {
  if (template.roles.length !== botIds.length) return;
  const parsed = BotTeamDefinitionSchema.safeParse({
    name,
    members: template.roles.map(({ role, manager }, i) => ({
      role,
      botId: botIds[i],
      managerId: manager === undefined ? undefined : botIds[manager],
    })),
    peerLinks: template.peers.map(([a, b]) => [botIds[a], botIds[b]]),
  });
  if (!parsed.success) return;
  const draft = {
    tasks: template.flow.tasks.map((task) => ({
      ...task,
      botId: botIds[templateRole(template, task.botId)] ?? "",
    })),
  };
  return { definition: parsed.data, draft };
}
