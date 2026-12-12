import type { BotMessageIntent, BotTeamDefinition } from "@rakazo/contracts";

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
