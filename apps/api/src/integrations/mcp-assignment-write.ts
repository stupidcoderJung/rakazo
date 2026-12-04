import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";

/** A previous API still needs the bot-wide unique key during the first rolling upgrade. */
export async function saveMemberMcpAssignments(
  tx: Pick<Prisma.TransactionClient, "botMcpServer">,
  assignments: Prisma.BotMcpServerCreateManyInput[],
) {
  if (!assignments.length) return [];
  const inserted = await tx.botMcpServer.createManyAndReturn({
    data: assignments,
    skipDuplicates: true,
  });
  if (inserted.length === assignments.length) return inserted;
  const keys = assignments.map(({ spaceId, userId, botId, serverId }) => ({
    spaceId,
    userId,
    botId,
    serverId,
  }));
  const saved = await tx.botMcpServer.findMany({ where: { OR: keys } });
  if (saved.length !== keys.length) {
    // The old key can skip another member's grant. Roll back card resolution and settings edits.
    throw new ClientError(
      "CONFLICT",
      "The server assignment could not be saved. Please try again after the server update.",
    );
  }
  return saved;
}
