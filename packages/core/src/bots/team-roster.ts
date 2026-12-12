import type { BotMessageIntent, BotTeamDefinition, TeamExecution } from "@rakazo/contracts";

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
    members,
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
  return { ...draft, members: draft.members.map((m) => (m.botId === botId ? { botId, role } : m)) };
}

export function hasPeerLink(draft: BotTeamDefinition, a: string, b: string) {
  return draft.peerLinks.some((pair) => pair.includes(a) && pair.includes(b));
}

/** A direct line permits questions and sharing material, never assigning a new task. */
export function teamRecipients(team: BotTeamDefinition, sender: string, intent: BotMessageIntent) {
  const [lead, ...peers] = team.members;
  if (!lead) return [];
  if (lead.botId === sender) return peers.map((m) => m.botId);
  if (intent === "request" || !peers.some((m) => m.botId === sender)) return [];
  return [
    lead.botId,
    ...team.peerLinks.flatMap(([a, b]) => (a === sender ? [b] : b === sender ? [a] : [])),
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
    if (from && to && from.role === to.role && wasLead === lead) return [];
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
