import { randomBytes, randomUUID } from "node:crypto";
import type { WorkspaceChange } from "@rakazo/contracts";
import { asSystem, createDb, provisionMessagingIdentity, runAsTenant } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { buildApprovalAskBlock } from "../../approvals/approval-ask.js";
import * as adapter from "../../integrations/team-repository.js";
import { EncryptedSecretStore } from "../../secrets/secrets.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "../tools/run-tool-gate.js";
import { repositoryPreview, workspaceTools } from "../tools/run-tools-workspace.js";
import {
  changeWorkspaceAccount,
  openWorkspaceAccount,
  workspaceAccounts,
  workspaceHistory,
} from "./team-accounts.js";

it.skipIf(!process.env.DATABASE_URL || process.env.VERIFY_DATABASE !== "1")(
  "isolates service identities and credentials across spaces, rotations and remote failures",
  async () => {
    const db = createDb(process.env.DATABASE_URL!);
    const prisma = asSystem(db.prisma);
    const { spaceId, userId, botId, threadId } = await provisionMessagingIdentity(prisma, {
      provider: "fixture",
      address: `accounts-${randomUUID()}`,
    });
    const actor = { spaceId, userId, email: "test@rakazo.test", isDeploymentOwner: false };
    const store = new EncryptedSecretStore(randomUUID());
    const signal = new AbortController().signal;
    const token = () => randomBytes(24).toString("hex");
    const first = token();
    const second = token();
    const target = { botId, service: "repository" as const };
    const connection = {
      server: "https://code.example.test",
      owner: "library",
      repository: "handbook",
      token: first,
    };
    const initial = { ...target, connection, version: 0, access: "edit" as const };
    let subject = "12";
    let offline = false;
    let beforeCall: () => Promise<void> = async () => {};
    const received: string[] = [];
    const compose = vi.spyOn(adapter, "repositoryAdapter").mockResolvedValue({
      verify: async (config) => ({ ...config, login: "editor", subject, project: "1" }),
      execute: async (binding, op, _, check) => {
        await beforeCall();
        await check();
        if (offline) throw Error(binding.token);
        received.push(binding.token);
        return op.action === "open" ? { issue: 12 } : { issues: [] };
      },
    });
    try {
      const other = await prisma.bot.create({
        data: { spaceId, userId, color: "ink", name: "Peer" },
      });
      const source = { botId, threadId, spaceId, userId, status: "running" };
      const task = await prisma.task.create({ data: { ...source, prompt: "Verify" } });
      const run = await prisma.run.create({
        data: {
          ...source,
          taskId: task.id,
          trigger: "user",
          leaseOwner: "worker",
          leaseFence: 3,
          leaseExpiresAt: new Date(Date.now() + 300000),
        },
      });
      await runAsTenant(actor, async () => {
        const ctx = {
          run,
          workerId: "worker",
          fence: 3,
          context: { signal },
          deps: {
            events: {},
            prisma: db.prisma,
            secretStore: store,
            deploymentLabs: ["bot_teams"],
          },
          tools: {
            builtins: ["repository_read", "repository_write", "wiki_read", "wiki_write"].map(
              (name) => ({ name }),
            ),
          },
        } as unknown as RunContext;
        const invoke = (name: string, args: Record<string, unknown>, claimedEffect = false) =>
          workspaceTools[name]!(ctx, {
            name,
            args,
            claimedEffect,
            effectKey: randomUUID(),
            finish: async (value: unknown) => value,
          } as unknown as ToolCall);
        const change = (input: WorkspaceChange) =>
          changeWorkspaceAccount(db.prisma, store, actor, input, signal);
        const accounts = () => workspaceAccounts(db.prisma, actor, store);
        const current = () =>
          db.prisma.botWorkspaceAccount.findUniqueOrThrow({
            where: { spaceId_botId_service: { ...target, spaceId } },
          });
        const read = (accountVersion: number) =>
          invoke("repository_read", { accountVersion, action: "issues" });
        await change({ botId, service: "wiki", version: 0, access: "edit" });
        await expect(read(1)).rejects.toThrow("unavailable");
        await change(initial);
        const stored = await current();
        expect(stored.ciphertext?.includes(first)).toBe(false);
        await expect(
          openWorkspaceAccount(store, { ...target, spaceId, botId: other.id }, stored, signal),
        ).rejects.toThrow("unavailable");
        await expect(
          openWorkspaceAccount(store, { ...target, spaceId, service: "wiki" }, stored, signal),
        ).rejects.toThrow("unavailable");
        await expect(
          change({ ...initial, botId: other.id, connection: { ...connection, token: token() } }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
        subject = "13";
        await expect(change({ ...initial, botId: other.id })).rejects.toMatchObject({
          code: "CONFLICT",
        });
        subject = "12";
        const accountInfo = await accounts();
        expect(accountInfo.accounts).toHaveLength(2);
        expect(JSON.stringify(accountInfo).includes(first)).toBe(false);
        await read(1);
        const external = {
          action: "open",
          title: "Review",
          text: "Check the draft",
          accountVersion: 1,
        };
        const longest = { ...external, text: `${"x".repeat(15999)}Z` };
        const summary = await repositoryPreview(ctx, longest);
        const card = buildApprovalAskBlock("effect", "repository_write", longest, [], { summary });
        expect(card).toMatchObject({
          kind: "ask",
          detail: [
            `${connection.server}/library/handbook`,
            "@editor",
            external.title,
            longest.text,
          ].join("\n"),
          actions: [{ id: "allow" }, { id: "deny" }],
        });
        expect(JSON.stringify(card)).not.toContain(first);
        expect(await repositoryPreview(ctx, { ...external, text: first })).toBeUndefined();
        await expect(invoke("repository_write", external)).rejects.toThrow("unavailable");
        await expect(
          invoke("repository_write", { ...external, token: first }, true),
        ).rejects.toThrow("operation");
        await expect(invoke("repository_write", external, true)).resolves.toEqual({ issue: 12 });
        await change({
          ...initial,
          version: 1,
          access: "read",
          connection: { ...connection, token: second },
        });
        await expect(read(1)).rejects.toThrow("unavailable");
        expect(await repositoryPreview(ctx, external)).toBeUndefined();
        await expect(invoke("repository_write", external, true)).rejects.toThrow("unavailable");
        await expect(
          invoke("repository_write", { ...external, accountVersion: 2 }, true),
        ).rejects.toThrow("unavailable");
        await read(2);
        expect(received.map((value) => (value === first ? 1 : value === second ? 2 : 0))).toEqual([
          1, 1, 2,
        ]);
        offline = true;
        await expect(read(2)).rejects.toThrow(/^Repository unavailable\.$/);
        const local = (await invoke("wiki_write", {
          action: "create",
          title: "Guide",
          text: "Still here",
        })) as { pageId: string; version: number };
        expect(local.version).toBe(1);
        const edits = await Promise.allSettled(
          ["one", "two"].map((text) =>
            invoke("wiki_write", { action: "edit", ...local, title: "Guide", text }),
          ),
        );
        expect(edits.filter((x) => x.status === "fulfilled")).toHaveLength(1);
        const history = await workspaceHistory(db.prisma, actor, target);
        expect(history.entries).toContainEqual(
          expect.objectContaining({ target: "#12", action: "open", version: 1 }),
        );
        expect(history.entries).toContainEqual(
          expect.objectContaining({ outcome: "failed", version: 2 }),
        );
        for (const value of [first, second])
          expect(JSON.stringify(history).includes(value)).toBe(false);
        offline = false;
        beforeCall = async () => {
          await change({ ...target, version: 2, access: null });
        };
        await expect(read(2)).rejects.toThrow("unavailable");
        expect(received.length).toBe(3);
        await expect(invoke("wiki_read", { pageId: local.pageId })).resolves.toMatchObject({
          current: 2,
        });
        await prisma.bot.update({ where: { id: botId }, data: { archivedAt: new Date() } });
        await expect(invoke("wiki_read", { pageId: local.pageId })).rejects.toThrow("unavailable");
        await expect(change({ ...initial, version: 3 })).rejects.toThrow("unavailable");
        await prisma.bot.update({ where: { id: botId }, data: { archivedAt: null } });
        await prisma.spaceMember.deleteMany({ where: { spaceId, userId } });
        await expect(invoke("wiki_read", { pageId: local.pageId })).rejects.toThrow("unavailable");
      });
    } finally {
      compose.mockRestore();
      await prisma.space.delete({ where: { id: spaceId } });
      await prisma.user.delete({ where: { id: userId } });
      await db.pool.end();
    }
  },
  45000,
);
