import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import type { Actor, BotTeamDefinition } from "@rakazo/contracts";
import { asSystem, createDb, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { openTeamRequest } from "./team-executions.js";

describe.skipIf(!process.env.VERIFY_DATABASE || !process.env.DATABASE_URL)("bot teams", () => {
  it("isolates teams and lets only one concurrent edit advance a revision", async () => {
    const org = randomUUID();
    const actor: Actor = {
      spaceId: randomUUID(),
      userId: randomUUID(),
      email: `${org}@rakazo.test`,
      isDeploymentOwner: false,
    };
    const other = { ...actor, userId: randomUUID(), email: `other-${actor.email}` };
    const outside = { ...actor, spaceId: randomUUID() };
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const db = asSystem(prisma);
    const router = createRouter({
      prisma,
      env: {},
      events: { notify: async () => {} },
    } as unknown as RouterDeps);
    const client = (who: Actor) => createRouterClient(router, { context: { actor: who } }).botTeams;
    const bot = (name: string, spaceId = actor.spaceId) =>
      db.bot.create({ data: { name, spaceId, userId: actor.userId, color: "blue" } });
    try {
      await db.user.createMany({
        data: [actor, other].map(({ userId, email }) => ({
          id: userId,
          email,
          name: "Test",
          emailVerified: false,
          labs: ["bot_teams"],
        })),
      });
      await db.organization.create({
        data: { id: org, name: "Example", slug: org, createdAt: new Date() },
      });
      await db.space.createMany({
        data: [actor, outside].map(({ spaceId }) => ({
          id: spaceId,
          name: "Space",
          organizationId: org,
        })),
      });
      const [lead, writer, foreign] = await Promise.all([
        bot("Lead"),
        bot("Writer"),
        bot("Other", outside.spaceId),
      ]);
      const team: BotTeamDefinition = {
        name: "Editorial",
        members: [lead, writer].map((b) => ({ botId: b.id, role: b.name })),
        peerLinks: [],
      };
      const input = { definition: team, clientNonce: randomUUID() };
      const api = client(actor);
      const created = await runAsTenant(actor, async () => {
        await expect(
          api.create({
            ...input,
            definition: { ...team, members: [team.members[0]!, { botId: foreign.id, role: "" }] },
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        const [a, b] = await Promise.all([api.create(input), api.create(input)]);
        expect(a.id).toBe(b.id);
        expect(await api.list()).toEqual([a]);
        return a;
      });
      const { id, version } = created;
      const thread = await db.thread.create({
        data: { spaceId: actor.spaceId, userId: actor.userId, botId: lead.id },
      });
      async function queued() {
        const data = {
          spaceId: actor.spaceId,
          userId: actor.userId,
          botId: lead.id,
          threadId: thread.id,
          status: "queued",
        };
        const task = await db.task.create({ data: { ...data, prompt: "Draft" } });
        return db.run.create({ data: { ...data, taskId: task.id, trigger: "user" } });
      }
      const root = await queued();
      const unrelated = await queued();
      const execution = await db.botTeamExecution.create({
        data: {
          teamId: id,
          spaceId: actor.spaceId,
          userId: actor.userId,
          version,
          definition: team,
          steps: { create: { id: root.id } },
        },
      });
      const selection = { id: execution.id };
      await runAsTenant(actor, async () => {
        expect(await api.list()).toMatchObject([{ id, activity: "working" }]);
        const menu = await api.lead({ botId: lead.id });
        expect(menu).toMatchObject({ teams: [{ id }], requests: [selection] });
        expect(await api.lead({ botId: writer.id })).toEqual({ teams: [], requests: [] });
        await db.user.update({ where: { id: actor.userId }, data: { labs: [] } });
        expect(
          await prisma.botTeamExecution.findFirst({
            where: openTeamRequest(actor),
            select: { id: true },
          }),
        ).toEqual(selection);
        expect(await api.lead({ botId: lead.id })).toMatchObject({
          teams: [],
          requests: [selection],
        });
        await db.user.update({ where: { id: actor.userId }, data: { labs: ["bot_teams"] } });
        expect(await api.history({ teamId: id })).toMatchObject([
          { ...selection, status: "working" },
        ]);
      });
      await runAsTenant(other, async () => {
        expect(await client(other).history({ teamId: id })).toEqual([]);
        expect(
          await prisma.botTeamExecution.findFirst({
            where: openTeamRequest(other),
            select: { id: true },
          }),
        ).toBeNull();
        expect((await client(other).lead({ botId: lead.id })).requests).toEqual([]);
        await expect(client(other).execution(selection)).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
        await expect(client(other).stop(selection)).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(await client(other).list()).toMatchObject([{ id, canEdit: false }]);
        await expect(client(other).archive({ id, version, archived: true })).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      });
      await runAsTenant(outside, async () => {
        await expect(client(outside).execution(selection)).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
        await expect(client(outside).stop(selection)).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(await client(outside).list()).toEqual([]);
        expect(await client(outside).lead({ botId: lead.id })).toEqual({ requests: [], teams: [] });
        await expect(
          client(outside).update({ id, version, definition: team }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      });
      await runAsTenant(actor, async () => {
        const createdAt = new Date();
        const membership = (who: Actor) => ({
          userId: who.userId,
          id: randomUUID(),
          role: "member",
          createdAt,
          organizationId: org,
        });
        await db.member.createMany({ data: [actor, other].map(membership) });
        await db.spaceMember.createMany({
          data: [actor, other, outside].map((who) => ({
            ...membership(who),
            spaceId: who.spaceId,
          })),
        });
        await expect(
          client(other).changeAccount({
            botId: writer.id,
            service: "wiki",
            access: "read",
            version: 0,
          }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await api.accounts()).toEqual({ canManage: false, accounts: [] });
        const first = {
          action: "create" as const,
          title: "Library hours",
          text: "금요일 재개관",
          clientNonce: randomUUID(),
          executionId: execution.id,
        };
        const [page, replayPage] = await Promise.all([api.wikiWrite(first), api.wikiWrite(first)]);
        expect(page).toEqual(replayPage);
        const { pageId } = page;
        const reader = client(other);
        expect((await reader.wikiSearch({ query: "LIBRARY" })).pages).toHaveLength(1);
        expect((await reader.wikiSearch({ query: "재개관" })).pages[0]?.pageId).toBe(pageId);
        expect((await reader.wikiRead({ pageId })).executionId).toBeUndefined();
        expect((await api.wikiRead({ pageId })).executionId).toEqual(execution.id);
        await expect(
          reader.wikiWrite({ ...first, clientNonce: randomUUID() }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
        await runAsTenant(outside, async () => {
          expect((await client(outside).wikiSearch({ query: "" })).pages).toEqual([]);
          await expect(client(outside).wikiRead({ pageId })).rejects.toMatchObject({
            code: "NOT_FOUND",
          });
          await expect(
            client(outside).wikiWrite({
              action: "comment",
              pageId,
              text: "hidden",
              clientNonce: randomUUID(),
            }),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
        });
        const simultaneous = await Promise.allSettled(
          [reader, api].map((c, i) =>
            c.wikiWrite({
              ...page,
              action: "edit",
              title: first.title,
              text: String(i),
              clientNonce: randomUUID(),
            }),
          ),
        );
        expect(simultaneous.filter((t) => t.status === "fulfilled")).toHaveLength(1);
        expect(simultaneous.find((t) => t.status === "rejected")?.reason).toMatchObject({
          code: "CONFLICT",
        });
        const comment = {
          pageId,
          action: "comment" as const,
          text: "Could you confirm?",
          clientNonce: randomUUID(),
        };
        await Promise.all([reader.wikiWrite(comment), reader.wikiWrite(comment)]);
        const restored = await api.wikiWrite({
          action: "restore",
          pageId,
          version: 2,
          from: 1,
          clientNonce: randomUUID(),
        });
        expect(restored.version).toBe(3);
        const snapshot = await api.wikiRead({ pageId });
        expect(snapshot.entries).toHaveLength(4);
        expect(snapshot.text).toBe(first.text);
        expect((await api.wikiRead({ pageId, version: 2 })).text).not.toBe(first.text);
        expect(snapshot.entries.find((e) => e.version === 3)?.restoredFrom).toEqual(1);
        await db.spaceMember.deleteMany({
          where: { spaceId: other.spaceId, userId: other.userId },
        });
        await expect(reader.wikiRead({ pageId })).rejects.toMatchObject({ code: "FORBIDDEN" });
        const draft = {
          tasks: [
            {
              key: "hidden",
              purpose: "private work",
              deliverable: "private results",
              botId: writer.id,
              useGoal: true,
              dependsOn: [],
              requiredTools: ["message_bot"],
            },
          ],
        };
        await api.saveWorkflow({ teamId: id, publish: true, revision: 0, draft });
        const save = {
          id,
          version,
          name: "Editorial pattern",
          workflowVersion: 1,
          clientNonce: randomUUID(),
        };
        await expect(client(other).saveTemplate(save)).rejects.toMatchObject({ code: "FORBIDDEN" });
        const [template, duplicate] = await Promise.all([
          api.saveTemplate(save),
          api.saveTemplate(save),
        ]);
        expect(template.id).toEqual(duplicate.id);
        for (const text of [lead.id, writer.id, "hidden", "private", "useGoal", "acceptFrom"])
          expect(JSON.stringify(template)).not.toContain(text);
        expect(await client(other).templates()).toEqual([template]);
        const copy = {
          name: "Second",
          clientNonce: randomUUID(),
          templateId: template.id,
          botIds: [writer.id, lead.id],
        };
        await runAsTenant(outside, async () => {
          expect(await client(outside).templates()).toEqual([]);
          await expect(client(outside).fromTemplate(copy)).rejects.toMatchObject({
            code: "NOT_FOUND",
          });
        });
        for (const botIds of [
          [lead.id, lead.id],
          [lead.id, foreign.id],
        ])
          await expect(api.fromTemplate({ ...copy, botIds })).rejects.toMatchObject({
            code: "BAD_REQUEST",
          });
        await db.bot.update({
          where: { id: lead.id },
          data: { disabledBuiltinTools: ["message_bot"] },
        });
        await expect(api.fromTemplate(copy)).rejects.toMatchObject({ code: "BAD_REQUEST" });
        await db.bot.update({ where: { id: lead.id }, data: { disabledBuiltinTools: [] } });
        const [second, replay, third] = await Promise.all([
          api.fromTemplate(copy),
          api.fromTemplate(copy),
          api.fromTemplate({ ...copy, clientNonce: randomUUID() }),
        ]);
        expect(second.id).toBe(replay.id);
        expect(third.id).not.toBe(second.id);
        const copied = await api.workflow({ teamId: second.id });
        expect(copied).toMatchObject({
          revision: 1,
          versions: [],
          draft: {
            tasks: [
              {
                key: "step1",
                botId: lead.id,
                purpose: "",
                deliverable: "",
                requiredTools: ["message_bot"],
              },
            ],
          },
        });
        await expect(
          api.saveWorkflow({ teamId: second.id, publish: true, revision: 1, draft: copied.draft! }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        await api.update({ id: second.id, version: second.version, definition: team });
        expect((await api.list()).find((r) => r.id === third.id)?.definition).toEqual(
          third.definition,
        );
        expect(await api.templates()).toEqual([template]);
        const card = await db.message.create({
          data: {
            role: "bot",
            threadId: thread.id,
            runId: root.id,
            botId: lead.id,
            seq: 1,
            blocks: [
              {
                kind: "ask",
                text: "Review the action",
                detail: "Private detail",
                status: "pending",
                approvalEffectId: randomUUID(),
              },
            ],
          },
        });
        await db.run.update({ where: { id: root.id }, data: { status: "waiting_input" } });
        const waiting = await api.execution(selection);
        expect(waiting.steps[0]).toMatchObject({
          actionMessageId: card.id,
          needsApproval: true,
          result: "",
        });
        expect(JSON.stringify(waiting)).not.toContain("Private detail");
        await db.message.update({
          where: { id: card.id },
          data: { blocks: [{ kind: "ask", text: "Review", expired: true, status: "answered" }] },
        });
        expect((await api.execution(selection)).steps[0]?.actionMessageId).toBeUndefined();
        await db.run.update({ where: { id: root.id }, data: { status: "queued" } });
        const changes = await Promise.allSettled(
          ["Alpha", "Beta"].map((name) =>
            api.update({ id, version, definition: { ...team, name } }),
          ),
        );
        expect(changes.filter((change) => change.status === "fulfilled")).toHaveLength(1);
        expect(changes.find((change) => change.status === "rejected")?.reason).toMatchObject({
          code: "CONFLICT",
        });
        await expect(api.archive({ id, version: 2, archived: true })).rejects.toMatchObject({
          code: "CONFLICT",
        });
        const archived = await api.archive({ id, version: 2, archived: true, stopMine: false });
        expect(await api.execution(selection)).toMatchObject({ status: "working" });
        expect(archived.archived).toBe(true);
        await db.bot.update({ where: { id: writer.id }, data: { archivedAt: new Date() } });
        await expect(api.archive({ id, version: 3, archived: false })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
        await db.bot.update({ where: { id: writer.id }, data: { archivedAt: null } });
        await expect(api.archive({ id, version: 3, archived: false })).resolves.toMatchObject({
          version: 4,
          archived: false,
        });
        await api.archive({ id, version: 4, archived: true, stopMine: true });
        expect(await api.execution(selection)).toMatchObject({ status: "cancelled" });
        await db.user.update({ where: { id: actor.userId }, data: { labs: [] } });
        await expect(api.list()).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(await api.stop(selection)).toEqual({ stopped: true });
        expect(await api.stop(selection)).toEqual({ stopped: true });
        expect(await api.execution(selection)).toMatchObject({
          status: "cancelled",
          steps: [{ id: root.id, status: "cancelled" }],
        });
        expect((await db.run.findUniqueOrThrow({ where: { id: unrelated.id } })).status).toBe(
          "queued",
        );
        expect(await db.botTeam.count({ where: { id } })).toBe(1);
      });
    } finally {
      await db.organization.deleteMany({ where: { id: org } });
      await db.user.deleteMany({ where: { id: { in: [actor.userId, other.userId] } } });
      await prisma.$disconnect();
      await pool.end();
    }
  });
});
