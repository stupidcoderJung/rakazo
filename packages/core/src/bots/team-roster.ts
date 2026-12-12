import type {
  BotMessageIntent,
  BotTeam,
  BotTeamDefinition,
  TeamExecution,
} from "@rakazo/contracts";

export function newTeamDefinition(): BotTeamDefinition {
  return { name: "", members: [], peerLinks: [] };
}

/** Only peers may have direct links. Changing the lead never grants new links. */
function withMembers(
  draft: BotTeamDefinition,
  members: BotTeamDefinition["members"],
): BotTeamDefinition {
  const peers = new Set(members.slice(1).map((m) => m.botId));
  return {
    ...draft,
    members: members.map((m, i) => {
      if (!m.managerId || (i && peers.has(m.managerId))) return m;
      const { managerId: _manager, ...root } = m;
      return root;
    }),
    peerLinks: draft.peerLinks.filter(([a, b]) => peers.has(a) && peers.has(b)),
  };
}

export function setTeamLead(draft: BotTeamDefinition, botId: string) {
  const current = draft.members.find((m) => m.botId === botId);
  return withMembers(draft, [
    current ?? { botId, role: "" },
    ...draft.members.filter((m) => m.botId !== botId),
  ]);
}

export function setTeammate(draft: BotTeamDefinition, botId: string, included: boolean) {
  if (included === draft.members.some((m) => m.botId === botId)) return draft;
  return withMembers(
    draft,
    included
      ? [...draft.members, { botId, role: "" }]
      : draft.members.filter((m) => m.botId !== botId),
  );
}

export function setTeamRole(draft: BotTeamDefinition, botId: string, role: string) {
  return { ...draft, members: draft.members.map((m) => (m.botId === botId ? { ...m, role } : m)) };
}

export function teamManager(team: BotTeamDefinition, botId: string) {
  const member = team.members.find((m) => m.botId === botId);
  return !member || member === team.members[0]
    ? undefined
    : (member.managerId ?? team.members[0]?.botId);
}
export function teamManagers(team: BotTeamDefinition, botId: string) {
  const below = new Set([botId]);
  for (let i = 0; i < team.members.length; i++) {
    const size = below.size;
    for (const member of team.members)
      if (member.managerId && below.has(member.managerId)) below.add(member.botId);
    if (size === below.size) break;
  }
  return team.members.filter((m) => !below.has(m.botId));
}
export function changeTeamManager(team: BotTeamDefinition, botId: string, managerId: string) {
  if (
    !teamManagers(team, botId).some((m) => m.botId === managerId) ||
    botId === team.members[0]?.botId
  )
    return team;
  return {
    ...team,
    members: team.members.map((m) =>
      m.botId === botId
        ? { ...m, managerId: managerId === team.members[0]?.botId ? undefined : managerId }
        : m,
    ),
  };
}

export function directReports(team: BotTeamDefinition, botId = team.members[0]?.botId) {
  return team.members.slice(1).filter((m) => (m.managerId ?? team.members[0]?.botId) === botId);
}

export function hasPeerLink(draft: BotTeamDefinition, a: string, b: string) {
  return draft.peerLinks.some((pair) => pair.includes(a) && pair.includes(b));
}

/** A direct line permits questions and sharing material, never assigning a new task. */
export function teamRecipients(team: BotTeamDefinition, sender: string, intent: BotMessageIntent) {
  if (!team.members.some((m) => m.botId === sender)) return [];
  const manager = teamManager(team, sender);
  const reports = directReports(team, sender).map((m) => m.botId);
  if (intent === "request") return reports;
  return [
    ...new Set([
      ...(manager ? [manager] : []),
      ...reports,
      ...team.peerLinks.flatMap(([a, b]) => (a === sender ? [b] : b === sender ? [a] : [])),
    ]),
  ];
}

export function setPeerLink(
  draft: BotTeamDefinition,
  a: string,
  b: string,
  enabled: boolean,
): BotTeamDefinition {
  const links = draft.peerLinks.filter((pair) => !pair.includes(a) || !pair.includes(b));
  if (enabled) links.push([a, b]);
  return { ...draft, peerLinks: links };
}

/** Only the original, explicitly selected user files can come along. Bot outputs stay in history. */
export function draftMaterials(run: TeamExecution, current: BotTeamDefinition) {
  const previous = run.roster.members;
  const sameLead = previous[0]?.botId === current.members[0]?.botId;
  const changes = Array.from(
    new Set([...previous, ...current.members].map((m) => m.botId)),
  ).flatMap((botId) => {
    const from = previous.find((m) => m.botId === botId);
    const to = current.members.find((m) => m.botId === botId);
    const wasLead = previous[0]?.botId === botId;
    const lead = current.members[0]?.botId === botId;
    if (from && to && from.role === to.role && from.managerId === to.managerId && wasLead === lead)
      return [];
    return [{ botId, from: from?.role, to: to?.role, wasLead, lead }];
  });
  return {
    changes,
    files: run.attachments.map((file) => ({ ...file, available: file.available && sameLead })),
  };
}

export function selectedDraftFiles(ids: string[], id: string, selected: boolean) {
  return selected ? [...new Set([...ids, id])] : ids.filter((x) => x !== id);
}

export function teamTicket(enabled: boolean, selection: string, title: string) {
  if (!enabled || selection === "none") return undefined;
  if (selection === "new") return title.trim() ? { title: title.trim() } : null;
  return { id: selection };
}

export function partnerChoices(team: BotTeam, teams: BotTeam[] | undefined) {
  return (
    teams?.filter(
      (t) =>
        t.id !== team.id &&
        !t.archived &&
        t.definition.acceptFrom?.includes(team.id) &&
        !t.definition.members.some((m) => team.definition.members.some((p) => p.botId === m.botId)),
    ) ?? []
  );
}
export function allowTeam(draft: BotTeamDefinition, id: string, allowed: boolean) {
  const acceptFrom = (draft.acceptFrom ?? []).filter((key) => key !== id);
  if (allowed) acceptFrom.push(id);
  return { ...draft, acceptFrom };
}
export function selectPartner(
  partners: Pick<BotTeam, "id" | "version">[],
  team: BotTeam,
  checked: boolean,
) {
  const next = partners.filter((p) => p.id !== team.id);
  if (checked) next.push({ id: team.id, version: team.version });
  return next;
}
