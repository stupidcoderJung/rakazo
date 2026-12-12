import { createHash, randomBytes } from "node:crypto";
import type { SecretStore } from "@rakazo/adapter-kit";
import type { Actor, WorkspaceChange, WorkspaceService } from "@rakazo/contracts";
import { WorkspaceAccess } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { isSpaceOwner } from "@rakazo/db";

type Scope = { spaceId: string; botId: string; service: WorkspaceService };
type Stored = Prisma.BotWorkspaceAccountGetPayload<object>;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const key = (a: Scope, version: number) =>
  digest(JSON.stringify([a.spaceId, a.botId, a.service, version]));
const unavailable = () => new ClientError("FORBIDDEN", "Account unavailable.");
const changed = () => new ClientError("CONFLICT", "Account changed. Reopen the settings.");

export async function workspaceAccounts(db: PrismaClient, actor: Actor) {
  const canManage = await isSpaceOwner(db, actor);
  if (!canManage) return { canManage, accounts: [] };
  const rows = await db.botWorkspaceAccount.findMany({
    where: { spaceId: actor.spaceId, service: "wiki" },
    select: { botId: true, version: true, access: true, updatedAt: true },
  });
  return {
    canManage,
    accounts: rows.map(({ botId, access, version, updatedAt }) => ({
      botId,
      service: "wiki" as const,
      version,
      access: WorkspaceAccess.nullable().parse(access),
      updatedAt: updatedAt.toISOString(),
    })),
  };
}
export async function workspaceHistory(
  db: PrismaClient,
  actor: Actor,
  input: { botId: string; service: WorkspaceService; cursor?: string },
) {
  if (!(await isSpaceOwner(db, actor))) throw unavailable();
  const { botId, service, cursor } = input;
  const entries = await db.botWorkspaceEvent.findMany({
    where: { botId, service, spaceId: actor.spaceId, ...(cursor ? { id: { lt: cursor } } : {}) },
    orderBy: { id: "desc" },
    take: 31,
  });
  return {
    entries: entries.slice(0, 30).map((row) => ({
      id: row.id,
      action: row.action,
      target: row.target,
      version: row.version,
      outcome: row.outcome,
      at: row.createdAt.toISOString(),
      ...(row.userId === actor.userId && row.executionId && row.runId
        ? { executionId: row.executionId, stepId: row.runId }
        : {}),
    })),
    next: entries.length > 30 ? entries[29]?.id : undefined,
  };
}
export async function changeWorkspaceAccount(
  db: PrismaClient,
  store: SecretStore,
  actor: Actor,
  input: WorkspaceChange,
  signal: AbortSignal,
) {
  const { spaceId, userId } = actor;
  const { botId, service, access } = input;
  const target = { spaceId, botId, service };
  if (!(await isSpaceOwner(db, actor))) throw unavailable();
  const version = input.version + 1;
  if (!input.version && !access) throw unavailable();
  const token = access ? randomBytes(32).toString("hex") : null;
  const context = {
    spaceId,
    userId,
    botId,
    operationId: "workspace-account",
    traceId: "workspace-account",
    signal,
  };
  const stored = token
    ? await store.put(token, context, { ephemeral: true, recordId: key(target, version) })
    : null;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bots WHERE id=${botId} AND "spaceId"=${spaceId} FOR UPDATE`;
    if (
      !(await isSpaceOwner(tx, actor)) ||
      !(await tx.bot.findFirst({
        where: { id: botId, spaceId, ...(access ? { archivedAt: null } : {}) },
        select: { id: true },
      }))
    )
      throw unavailable();
    const where = { spaceId_botId_service: target };
    const prior = await tx.botWorkspaceAccount.findUnique({
      where,
      select: { version: true, access: true },
    });
    if ((prior?.version ?? 0) !== input.version) throw changed();
    const data = {
      access,
      version,
      ciphertext: stored?.ciphertext ?? null,
      tokenHash: token ? digest(token) : null,
      subjectHash: null,
    };
    await tx.botWorkspaceAccount.upsert({
      where,
      create: { ...target, ...data },
      update: data,
      select: { id: true },
    });
    const action = !access ? "disconnect" : prior?.access ? "rotate" : "connect";
    await tx.botWorkspaceEvent.create({
      data: { ...target, userId, version, action, target: access, outcome: "done" },
    });
    return { version };
  });
}

/** A copied reference cannot authorize another service, bot or revision. */
export async function openWorkspaceAccount(
  store: SecretStore,
  target: Scope,
  row: Stored,
  signal: AbortSignal,
) {
  if (!row.ciphertext || !row.tokenHash || !row.access) throw unavailable();
  try {
    const raw = await store.load(row.ciphertext, { recordId: key(target, row.version), signal });
    if (digest(raw) !== row.tokenHash) throw unavailable();
    return raw;
  } catch {
    throw unavailable();
  }
}
