import { Buffer } from "node:buffer";
import type { RepositoryConnection, RepositoryOperation } from "@rakazo/contracts";
import { ClientError, deadlineSignal } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { z } from "zod";
import { readBoundedText } from "../../integrations/connector-http.js";
import type { BoundRepository, RepositoryAdapter } from "../../integrations/team-repository.js";
import type { RemoteTransportDependencies, RemoteUrlPolicy } from "../../mcp/remote-mcp.js";
import { createSafeRemoteFetch } from "../../mcp/remote-mcp.js";

const id = z.number().int().positive();
const login = z.string().regex(/^[\w.-]{1,100}$/);
const account = z.object({ id, login });
const repository = z.object({
  id,
  full_name: z.string(),
  permissions: z.object({ pull: z.boolean(), push: z.boolean() }),
  has_wiki: z.boolean(),
});
const issue = z.object({ number: id, title: z.string(), state: z.string() });
// The server returns a query-escaped wiki path, including its dash marker. Hand
// the caller a decoded name so the next read encodes the segment exactly once.
const page = z.object({
  title: z.string(),
  sub_url: z.string().transform((value) => decodeURIComponent(value.replaceAll("+", " "))),
});
const note = z.object({ id, body: z.string(), user: z.object({ login }).nullish() });
const unavailable = () =>
  new ClientError("BAD_REQUEST", "Check the server, repository and bot access.");
type Send = (path: string, body?: Record<string, string>) => Promise<unknown>;

function base(input: RepositoryConnection) {
  const url = new URL(input.server);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/[\w./-]*$/.test(url.pathname)
  )
    throw unavailable();
  return url.href.replace(/\/+$/, "");
}
async function request<T>(
  config: RepositoryConnection,
  remote: RemoteTransportDependencies & RemoteUrlPolicy,
  signal: AbortSignal,
  check: () => Promise<void>,
  work: (send: Send) => Promise<T>,
) {
  const fetch = createSafeRemoteFetch(remote.fetch, remote.resolveHostname, remote);
  const timeout = deadlineSignal(20000, signal);
  try {
    const url = base(config);
    if ([url, config.owner, config.repository].some((item) => item.includes(config.token)))
      throw unavailable();
    const send: Send = async (path, body) => {
      await check();
      timeout.throwIfAborted();
      const response = await fetch(`${url}/api/v1${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `token ${config.token}`,
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        signal: timeout,
        body: body ? JSON.stringify(body) : undefined,
      });
      const { text, truncated } = await readBoundedText(response, 256000);
      if (!response.ok || truncated) throw unavailable();
      const result: unknown = JSON.parse(text);
      if (JSON.stringify(result).includes(config.token)) throw unavailable();
      return result;
    };
    return await work(send);
  } catch {
    throw unavailable();
  } finally {
    await bestEffort("close repository transport", fetch.close());
  }
}
const pathFor = (c: RepositoryConnection) =>
  `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repository)}`;
async function inspect(c: RepositoryConnection, send: Send, write: boolean) {
  const actor = account.parse(await send("/user"));
  const project = repository.parse(await send(pathFor(c)));
  if (
    !project.permissions.pull ||
    (write && !project.permissions.push) ||
    project.full_name.toLowerCase() !== `${c.owner}/${c.repository}`.toLowerCase()
  )
    throw unavailable();
  return { actor, project };
}

async function perform(c: BoundRepository, op: RepositoryOperation, send: Send) {
  const write = "text" in op;
  const { actor, project } = await inspect(c, send, write);
  if (String(actor.id) !== c.subject || String(project.id) !== c.project) throw unavailable();
  const path = pathFor(c);
  const pagination = `page=${"page" in op ? (op.page ?? 1) : 1}&limit=20`;
  if (
    (op.action === "pages" || op.action === "page" || op.action === "publish") &&
    !project.has_wiki
  )
    throw unavailable();
  switch (op.action) {
    case "issues":
      return z.array(issue).parse(await send(`${path}/issues?type=issues&state=all&${pagination}`));
    case "issue":
      return issue.extend({ body: z.string() }).parse(await send(`${path}/issues/${op.issue}`));
    case "comments":
      return z.array(note).parse(await send(`${path}/issues/${op.issue}/comments?${pagination}`));
    case "pages":
      return z
        .array(page)
        .parse(await send(`${path}/wiki/pages?${pagination}`))
        .map((p) => ({ name: p.sub_url, title: p.title }));
    case "page": {
      const p = page
        .extend({ content_base64: z.string() })
        .parse(await send(`${path}/wiki/page/${encodeURIComponent(op.name)}`));
      const text = Buffer.from(p.content_base64, "base64").toString("utf8");
      return { name: p.sub_url, title: p.title, text };
    }
    case "publish": {
      const published = page.parse(
        await send(`${path}/wiki/new`, {
          title: op.name,
          content_base64: Buffer.from(op.text).toString("base64"),
          message: op.name,
        }),
      );
      return { name: published.sub_url };
    }
    case "open":
      return {
        issue: issue.parse(await send(`${path}/issues`, { title: op.title, body: op.text })).number,
      };
    case "reply":
      return {
        comment: note.parse(await send(`${path}/issues/${op.issue}/comments`, { body: op.text }))
          .id,
      };
  }
}
export function createRepositoryAdapter(
  remote: RemoteTransportDependencies & RemoteUrlPolicy = {},
): RepositoryAdapter {
  return {
    verify: (config, access, signal) =>
      request(
        config,
        remote,
        signal,
        async () => {},
        async (send) => {
          const { actor, project } = await inspect(config, send, access === "edit");
          return {
            ...config,
            server: base(config),
            subject: String(actor.id),
            login: actor.login,
            project: String(project.id),
          };
        },
      ),
    execute: (binding, operation, signal, check) =>
      request(binding, remote, signal, check, async (send) => {
        const result = await perform(binding, operation, send);
        if (JSON.stringify(result).includes(binding.token)) throw unavailable();
        return result;
      }),
  };
}
