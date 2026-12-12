import type { RepositoryOperation, WorkspaceService } from "@rakazo/contracts";
import {
  disabledBuiltinToolSet,
  RepositoryRead,
  RepositoryWrite,
  WikiRead,
  WikiSearch,
  WikiWrite,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { boundRepository, repositoryAdapter } from "../../integrations/team-repository.js";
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
    select: { service: true, access: true, version: true },
  });
  const names = new Map<string, number>();
  for (const row of rows) {
    if (row.service === "wiki") {
      names.set("wiki_read", row.version);
      if (row.access === "edit") names.set("wiki_write", row.version);
    } else if (row.service === "repository") {
      names.set("repository_read", row.version);
      if (row.access === "edit") names.set("repository_write", row.version);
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
  call: Pick<ToolCall, "name">,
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

async function repositoryAccess(
  tx: Prisma.TransactionClient,
  ctx: RunContext,
  operation: RepositoryOperation,
) {
  const write = "text" in operation;
  const { event, token } = await authorize(
    tx,
    ctx,
    { name: write ? "repository_write" : "repository_read" },
    "repository",
    write,
  );
  if (event.version !== operation.accountVersion) denied();
  const binding = boundRepository.parse(JSON.parse(token));
  if (JSON.stringify(operation).includes(binding.token)) denied();
  return { event, binding };
}

/** Only a verified destination can appear on a card. A rotation invalidates its replay. */
export async function repositoryPreview(ctx: RunContext, input: Record<string, unknown>) {
  const op = RepositoryWrite.safeParse(input).data;
  if (!op) return;
  const current = await ctx.deps.prisma
    .$transaction((tx) => repositoryAccess(tx, ctx, op))
    .catch((error: unknown) => {
      if (error instanceof ClientError) return null;
      throw error;
    });
  if (!current) return;
  const { server, owner, repository, login } = current.binding;
  return {
    title:
      op.action === "open"
        ? "Open an issue?"
        : op.action === "reply"
          ? `Comment on #${op.issue}?`
          : "Publish a wiki page?",
    lines: [
      `${server}/${owner}/${repository}`,
      `@${login}`,
      op.action === "open" ? op.title : op.action === "publish" ? op.name : "",
      op.text,
    ],
  };
}

async function repository(ctx: RunContext, call: ToolCall) {
  const write = call.name === "repository_write";
  const operation = (write ? RepositoryWrite : RepositoryRead).safeParse(call.args).data;
  if (!operation) throw new ClientError("BAD_REQUEST", "Check the repository operation.");
  const db = ctx.deps.prisma;
  if (write && (!call.claimedEffect || call.bypassApproval)) denied();
  const adapter = await repositoryAdapter(ctx.deps.mcpAllowPrivateEndpoint === true);
  const { binding, id } = await db.$transaction(async (tx) => {
    const { event, binding } = await repositoryAccess(tx, ctx, operation);
    const target =
      "issue" in operation
        ? `#${operation.issue}`
        : "name" in operation
          ? operation.name
          : `${binding.owner}/${binding.repository}`;
    const { id } = await tx.botWorkspaceEvent.create({
      data: { ...event, action: operation.action, target, outcome: "pending" },
      select: { id: true },
    });
    return { binding, id };
  });
  const check = async () => {
    await db.$transaction((tx) => repositoryAccess(tx, ctx, operation).then(() => {}));
  };
  let result: unknown;
  try {
    result = await adapter.execute(binding, operation, ctx.context.signal, check);
  } catch {
    await db.botWorkspaceEvent.updateMany({
      where: { id, spaceId: ctx.run.spaceId },
      data: { outcome: write ? "unknown" : "failed" },
    });
    throw new ClientError(
      "BAD_REQUEST",
      write
        ? "Delivery unconfirmed. Check the repository before retrying."
        : "Repository unavailable.",
    );
  }
  const opened =
    operation.action === "open" &&
    result &&
    typeof result === "object" &&
    "issue" in result &&
    typeof result.issue === "number"
      ? `#${result.issue}`
      : undefined;
  await db.botWorkspaceEvent.updateMany({
    where: { id, spaceId: ctx.run.spaceId },
    data: { outcome: "done", target: opened },
  });
  return call.finish(result);
}

export const workspaceTools: ToolHandlers = {
  wiki_read: wiki,
  wiki_write: wiki,
  repository_read: repository,
  repository_write: repository,
};
