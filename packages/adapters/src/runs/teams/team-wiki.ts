import { createHash, randomUUID } from "node:crypto";
import type { Actor, WikiPage, WikiRead, WikiSearch, WikiWrite } from "@rakazo/contracts";
import { WikiContent } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";

type Viewer = Pick<Actor, "spaceId" | "userId">;
type Writer = Viewer & { botId?: string; accountVersion?: number; author: string };
type Row = Prisma.WikiEntryGetPayload<object>;
type Db = Prisma.TransactionClient;
function missing(): never {
  throw new ClientError("NOT_FOUND", "Page unavailable.");
}
function content(row: Row) {
  return readJsonColumn(
    WikiContent,
    row.wikiContent,
    { table: "wiki_entries", column: "content", id: row.id },
    "reject",
  );
}
function attribution(row: Row, author: string) {
  return { author, bot: !!row.botId, at: row.createdAt.toISOString() };
}
function card(row: Row, doc = content(row)) {
  if (!row.version || !doc.title) missing();
  return {
    ...attribution(row, doc.author),
    title: doc.title,
    version: row.version,
    pageId: row.pageId,
  };
}
export async function wikiMember(db: Db, { spaceId, userId }: Viewer) {
  const membership = await db.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId, userId } },
    select: { member: { select: { user: { select: { name: true } } } } },
  });
  if (!membership) throw new ClientError("FORBIDDEN", "Space membership required.");
  return membership.member.user.name;
}
/** Scan only current revisions in bounded batches. Text remains searchable with encrypted storage. */
export async function searchWiki(db: Db, actor: Viewer, input: WikiSearch) {
  await wikiMember(db, actor);
  const query = input.query.normalize().toLowerCase();
  const pages = [];
  let cursor = input.cursor;
  for (let i = 0; i < 5; i++) {
    const rows = await db.wikiEntry.findMany({
      where: { spaceId: actor.spaceId, current: true, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: "desc" },
      take: 30,
    });
    for (const row of rows) {
      cursor = row.id;
      const doc = content(row);
      if (
        !query ||
        [doc.title, doc.text].some((value) => value?.normalize().toLowerCase().includes(query))
      )
        pages.push(card(row, doc));
      if (pages.length === 30) return { pages, next: cursor };
    }
    if (rows.length < 30) return { pages };
  }
  return { pages, next: cursor };
}

export async function readWiki(db: Db, actor: Viewer, input: WikiRead): Promise<WikiPage> {
  await wikiMember(db, actor);
  const where = { spaceId: actor.spaceId, pageId: input.pageId };
  const head = await db.wikiEntry.findFirst({ where: { ...where, current: true } });
  if (!head?.version) missing();
  const row =
    input.version && input.version !== head.version
      ? await db.wikiEntry.findFirst({ where: { ...where, version: input.version } })
      : head;
  if (!row) missing();
  const entries = await db.wikiEntry.findMany({
    where: { ...where, ...(input.cursor ? { id: { lt: input.cursor } } : {}) },
    orderBy: { id: "desc" },
    take: 31,
  });
  const doc = content(row);
  const link = (entry: Row) =>
    entry.userId === actor.userId && entry.executionId ? entry.executionId : undefined;
  return {
    ...card(row, doc),
    current: head.version,
    text: doc.text,
    executionId: link(row),
    entries: entries.slice(0, 30).map((entry) => {
      const data = content(entry);
      return {
        ...attribution(entry, data.author),
        id: entry.id,
        version: entry.version,
        comment: entry.version ? undefined : data.text,
        executionId: link(entry),
        restoredFrom: entry.restoredFrom,
      };
    }),
    next: entries.length > 30 ? entries[29]?.id : undefined,
  };
}

export async function writeWiki(tx: Db, actor: Writer, input: WikiWrite) {
  const { spaceId, userId, botId, accountVersion, author } = actor;
  const { executionId } = input;
  const nonce = createHash("sha256")
    .update(JSON.stringify([userId, botId, input.clientNonce]))
    .digest("hex");
  // Serialize retries of just this operation, including first writes with no page row to lock.
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${spaceId + nonce},0))`;
  const prior = await tx.wikiEntry.findUnique({
    where: { spaceId_nonce: { spaceId, nonce } },
    select: { pageId: true, version: true },
  });
  if (prior?.version) return { pageId: prior.pageId, version: prior.version };
  const pageId = prior?.pageId ?? ("pageId" in input ? input.pageId : randomUUID());
  const where = { spaceId, pageId };
  const head =
    input.action === "create" && !prior
      ? null
      : await tx.wikiEntry.findFirst({
          where: { ...where, current: true },
          select: { id: true, version: true },
        });
  if (input.action !== "create" && !head) missing();
  if (prior) return { pageId, version: head!.version! };
  if (
    executionId &&
    !(await tx.botTeamExecution.findFirst({
      where: { id: executionId, spaceId, userId },
      select: { id: true },
    }))
  )
    throw new ClientError("NOT_FOUND", "Request unavailable.");
  const comment = input.action === "comment";
  const version = (head?.version ?? 0) + (comment ? 0 : 1);
  const data = { spaceId, userId, pageId, botId, accountVersion, nonce, executionId };
  let body: ReturnType<typeof content>;
  if (input.action === "restore") {
    const old = await tx.wikiEntry.findFirst({ where: { ...where, version: input.from } });
    if (!old || input.from >= input.version) missing();
    body = { ...content(old), author };
  } else body = { author, text: input.text, ...("title" in input ? { title: input.title } : {}) };
  if ("version" in input) {
    const changed = await tx.wikiEntry.updateMany({
      where: { ...where, current: true, version: input.version, id: head!.id },
      data: { current: false },
    });
    if (!changed.count)
      throw new ClientError("CONFLICT", "Page changed. Review the latest revision before saving.");
  }
  await tx.wikiEntry.create({
    data: {
      ...data,
      current: !comment,
      version: comment ? null : version,
      wikiContent: body,
      restoredFrom: input.action === "restore" ? input.from : null,
    },
    select: { id: true },
  });
  return { pageId, version };
}
