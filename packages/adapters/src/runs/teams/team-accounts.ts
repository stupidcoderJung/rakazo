import { createHash, randomBytes } from "node:crypto";
import type { SecretStore } from "@rakazo/adapter-kit";
import type { Actor, WorkspaceChange, WorkspaceService } from "@rakazo/contracts";
import { WorkspaceAccess } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { isSpaceOwner } from "@rakazo/db";
import { boundRepository, repositoryAdapter } from "../../integrations/team-repository.js";

type Scope = { spaceId: string; botId: string; service: WorkspaceService };
type Stored = Prisma.BotWorkspaceAccountGetPayload<object>;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const key = (a: Scope, version: number) =>
  digest(JSON.stringify([a.spaceId, a.botId, a.service, version]));
const unavailable = () => new ClientError("FORBIDDEN", "Account unavailable.");
const changed = () => new ClientError("CONFLICT", "Account changed. Reopen the settings.");

export async function workspaceAccounts(db: PrismaClient, actor: Actor, store: SecretStore) {
  const canManage = await isSpaceOwner(db, actor);
  if (!canManage) return { canManage, accounts: [] };
  const rows = await db.botWorkspaceAccount.findMany({
    where: { spaceId: actor.spaceId, service: { in: ["wiki", "repository"] } },
  });
  const accounts = await Promise.all(
    rows.map(async (row) => {
      const service: WorkspaceService = row.service === "wiki" ? "wiki" : "repository";
      const { botId, version, access, updatedAt } = row;
      let destination:
        | { server: string; owner: string; repository: string; login: string }
        | undefined;
      if (service === "repository" && access) {
        try {
          const raw = await openWorkspaceAccount(
            store,
            { spaceId: actor.spaceId, botId, service },
            row,
            new AbortController().signal,
          );
          const { server, owner, repository, login } = boundRepository.parse(JSON.parse(raw));
          destination = { server, owner, repository, login };
        } catch {
          /* An unavailable credential must still be removable. */
        }
      }
      return {
        botId,
        version,
        service,
        access: WorkspaceAccess.nullable().parse(access),
        updatedAt: updatedAt.toISOString(),
        destination,
      };
    }),
  );
  return { canManage, accounts };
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
  allowPrivateEndpoint = false,
) {
  const { spaceId, userId } = actor;
  const { botId, service, access } = input;
  const target = { spaceId, botId, service };
  if (!(await isSpaceOwner(db, actor))) throw unavailable();
  const version = input.version + 1;
  if (!input.version && !access) throw unavailable();
  const available = () =>
    db.bot.findFirst({ where: { id: botId, spaceId, archivedAt: null }, select: { id: true } });
  if (access && !(await available())) throw unavailable();
  const verified =
    access && input.connection
      ? await (await repositoryAdapter(allowPrivateEndpoint)).verify(
          input.connection,
          access,
          signal,
        )
      : null;
  const token = access ? (verified?.token ?? randomBytes(32).toString("hex")) : null;
  const subjectHash = verified ? digest(JSON.stringify([verified.server, verified.subject])) : null;
  const context = {
    spaceId,
    userId,
    botId,
    operationId: "workspace-account",
    traceId: "workspace-account",
    signal,
  };
  const stored = token
    ? await store.put(verified ? JSON.stringify(verified) : token, context, {
        ephemeral: true,
        recordId: key(target, version),
      })
    : null;
  return db
    .$transaction(async (tx) => {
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
        select: { version: true, access: true, tokenHash: true },
      });
      if ((prior?.version ?? 0) !== input.version) throw changed();
      if (token && prior?.tokenHash === digest(token))
        throw new ClientError("BAD_REQUEST", "Choose a new token.");
      const data = {
        access,
        version,
        ciphertext: stored?.ciphertext ?? null,
        tokenHash: token ? digest(token) : null,
        subjectHash,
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
    })
    .catch((error: unknown) => {
      if (
        error instanceof ClientError ||
        !(error && typeof error === "object" && "code" in error && error.code === "P2002")
      )
        throw error;
      throw new ClientError("CONFLICT", "Use a separate account and token for this bot.");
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
    if (target.service === "repository") {
      const binding = boundRepository.parse(JSON.parse(raw));
      if (
        digest(binding.token) !== row.tokenHash ||
        digest(JSON.stringify([binding.server, binding.subject])) !== row.subjectHash
      )
        throw unavailable();
    } else if (digest(raw) !== row.tokenHash) throw unavailable();
    return raw;
  } catch {
    throw unavailable();
  }
}
