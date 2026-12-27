import { bestEffort } from "@rakazo/logging";
import { helperToolAllowed } from "../../tasks/background-helpers.js";
import { runningHelpers } from "../../tasks/running-helpers.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import type { RunRecords } from "./run-assembly-records.js";
import { BOT_DIRECTORY_LIMIT } from "./run-instructions.prompt.js";

export type PreloadedRunMetadata = {
  hasMessagingIdentity: boolean;
  emailName: { name: string } | null;
  teammates: Array<{ id: string; name: string; description: string }>;
  otherGroups: Array<{ id: string }>;
  runningSubagents: Awaited<ReturnType<typeof runningHelpers>> | undefined;
};

export async function preloadRunMetadata(
  hold: RunHold,
  records: RunRecords,
): Promise<PreloadedRunMetadata> {
  const { deps, run } = hold;
  const { bot, conversationThread, privateMemberUserId, thread } = records;
  const [hasMessagingIdentity, emailName, teammates, otherGroups, runningSubagents] =
    await Promise.all([
      deps.messaging?.hasIdentity(bot, privateMemberUserId) ?? false,
      deps.inboundEmailDomain
        ? deps.prisma.botEmailAddress.findUnique({
            where: { botId: bot.id },
            select: { name: true },
          })
        : null,
      conversationThread.groupId
        ? []
        : deps.prisma.bot.findMany({
            where: {
              spaceId: run.spaceId,
              archivedAt: null,
              id: { not: bot.id },
              thread: { isNot: null },
            },
            select: { id: true, name: true, description: true },
            orderBy: { createdAt: "asc" },
            take: BOT_DIRECTORY_LIMIT,
          }),
      deps.prisma.chatGroup.findMany({
        where: {
          spaceId: run.spaceId,
          archivedAt: null,
          thread: { isNot: null },
          members: { some: { botId: bot.id } },
          ...(conversationThread.groupId ? { id: { not: conversationThread.groupId } } : {}),
        },
        select: { id: true },
        take: 1,
      }),
      helperToolAllowed("stop_subagent", run.trigger) && !records.nonOwnerChatRun
        ? bestEffort(
            "load running subagents",
            runningHelpers(deps.prisma, { threadId: thread.id, botId: run.botId }),
          )
        : Promise.resolve(undefined),
    ]);
  return { hasMessagingIdentity, emailName, teammates, otherGroups, runningSubagents };
}
