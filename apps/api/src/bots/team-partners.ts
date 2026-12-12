import type { BotTeam, BotTeamDefinition, TeamPartner } from "@rakazo/contracts";
import { BotTeamDefinitionSchema, TEAM_ROLE_LIMIT } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";

/** A child execution starts at its assigned lead run. It shares the requester, ledger
 * and cancellation fence. No participant can be reached by two reporting paths. */
export async function includePartners(
  tx: Prisma.TransactionClient,
  spaceId: string,
  origin: string,
  source: BotTeamDefinition,
  targets: Pick<BotTeam, "id" | "version">[],
) {
  const partners: TeamPartner[] = [];
  const members = [...source.members];
  const peerLinks = [...source.peerLinks];
  for (const { id, version } of [...targets].sort((a, b) => a.id.localeCompare(b.id))) {
    if (origin === id || partners.some((p) => p.id === id))
      throw new ClientError("BAD_REQUEST", "A team cannot call itself.");
    await tx.$queryRaw`SELECT id FROM bot_teams WHERE id=${id} AND "spaceId"=${spaceId} FOR SHARE`;
    const row = await tx.botTeam.findFirst({ where: { id, spaceId, archivedAt: null, version } });
    const team =
      row &&
      readJsonColumn(
        BotTeamDefinitionSchema,
        row.definition,
        { table: "bot_teams", column: "definition", id },
        "reject",
      );
    if (!team?.acceptFrom?.includes(origin))
      throw new ClientError("FORBIDDEN", "This team does not accept the request.");
    const lead = team.members[0]!;
    const memberIds = team.members.map((m) => m.botId);
    if (members.some((m) => memberIds.includes(m.botId)))
      throw new ClientError("BAD_REQUEST", "Choose teams with separate reporting lines.");
    members.push(
      {
        ...lead,
        role: [team.name, lead.role].filter(Boolean).join(" · ").slice(0, TEAM_ROLE_LIMIT),
      },
      ...team.members.slice(1).map((m) => ({ ...m, managerId: m.managerId ?? lead.botId })),
    );
    peerLinks.push(...team.peerLinks);
    partners.push({ id, version, name: team.name, leadId: lead.botId, memberIds });
  }
  const result = BotTeamDefinitionSchema.safeParse({ ...source, members, peerLinks });
  if (!result.success) throw new ClientError("BAD_REQUEST", "Choose fewer teams.");
  return { definition: result.data, partners };
}
