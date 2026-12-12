import type { WorkspaceService } from "@rakazo/contracts";
import { disabledBuiltinToolSet, WikiRead, WikiSearch, WikiWrite } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import type { RunContext } from "../assembly/run-context.js";
import { openWorkspaceAccount } from "../teams/team-accounts.js";
import { readWiki, searchWiki, writeWiki } from "../teams/team-wiki.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

export async function workspaceToolNames(
  db: PrismaClient,
  run: Pick<RunContext["run"], "spaceId" | "userId" | "botId">,
) {
  const { botId, spaceId } = run;
  const rows = await db.botWorkspaceAccount.findMany({
    where: { spaceId, botId, access: { not: null } },
    select: { service: true, access: true },
  });
  const names = new Set<string>();
  for (const row of rows) {
    if (row.service === "wiki") {
      names.add("wiki_read");
      if (row.access === "edit") names.add("wiki_write");
    }
  }
  return names;
}
function denied(): never {
  throw new ClientError("FORBIDDEN", "Account unavailable.");
}

async function authorize(
  tx: Prisma.TransactionClient,
  ctx: RunContext,
  call: ToolCall,
  service: WorkspaceService,
  write: boolean,
) {
  const { run, workerId, fence, deps } = ctx;
  const { spaceId, userId, botId } = run;
  if (!ctx.tools.builtins.some((t) => t.name === call.name)) denied();
  const target = { spaceId, botId, service };
  await tx.$queryRaw`SELECT id FROM bot_workspace_accounts WHERE "spaceId"=${spaceId} AND "botId"=${botId} AND service=${service} FOR SHARE`;
  const row = await tx.botWorkspaceAccount.findUnique({ where: { spaceId_botId_service: target } });
  if (!row?.access || (write && row.access !== "edit")) denied();
  const current = await tx.run.findFirst({
    where: {
      id: run.id,
      botId,
      userId,
      spaceId,
      leaseOwner: workerId,
      leaseFence: fence,
      leaseExpiresAt: { gt: new Date() },
      status: "running",
      bot: { archivedAt: null, spaceId },
      space: { memberships: { some: { userId } } },
      thread: { spaceId, groupId: null, OR: [{ memberUserId: null }, { memberUserId: userId }] },
      ...(run.teamStep
        ? {
            teamStep: {
              executionId: run.teamStep.execution.id,
              execution: { spaceId, userId, stoppedAt: null },
            },
          }
        : { trigger: "user", teamStep: null }),
    },
    select: { bot: { select: { name: true, userId: true, disabledBuiltinTools: true } } },
  });
  if (
    !current ||
    (!run.teamStep && current.bot.userId !== userId) ||
    disabledBuiltinToolSet(current.bot.disabledBuiltinTools).has(call.name)
  )
    denied();
  if (
    !deps.deploymentLabs?.includes("bot_teams") &&
    !(await tx.user.findFirst({
      where: { id: userId, labs: { has: "bot_teams" } },
      select: { id: true },
    }))
  )
    denied();
  const token = await openWorkspaceAccount(deps.secretStore, target, row, ctx.context.signal);
  const actor = { spaceId, userId, botId, accountVersion: row.version, author: current.bot.name };
  const event = {
    spaceId,
    userId,
    botId,
    service,
    runId: run.id,
    executionId: run.teamStep?.execution.id,
    version: row.version,
  };
  return { actor, event, token };
}

async function wiki(ctx: RunContext, call: ToolCall) {
  const { args, name, effectKey } = call;
  const write = name === "wiki_write";
  const change =
    write && !Object.hasOwn(args, "clientNonce") && !Object.hasOwn(args, "executionId")
      ? WikiWrite.safeParse({
          ...args,
          clientNonce: effectKey,
          executionId: ctx.run.teamStep?.execution.id,
        }).data
      : undefined;
  const read = write ? undefined : WikiRead.safeParse(args).data;
  const search = write ? undefined : WikiSearch.safeParse(args).data;
  if (!change && !read && !search)
    throw new ClientError("BAD_REQUEST", "Check the wiki operation and page version.");
  const db = ctx.deps.prisma;
  const result = await db.$transaction(async (tx) => {
    const { actor, event } = await authorize(tx, ctx, call, "wiki", write);
    const result = change
      ? await writeWiki(tx, actor, change)
      : read
        ? await readWiki(tx, actor, read)
        : await searchWiki(tx, actor, search!);
    const action = change?.action ?? (read ? "read" : "search");
    const target = "pageId" in result ? result.pageId : null;
    await tx.botWorkspaceEvent.create({ data: { ...event, action, target, outcome: "done" } });
    return result;
  });
  if (write) await ctx.deps.events.publishSpaceChange?.(ctx.run.spaceId, "botTeams");
  return call.finish(result);
}

export const workspaceTools: ToolHandlers = { wiki_read: wiki, wiki_write: wiki };
