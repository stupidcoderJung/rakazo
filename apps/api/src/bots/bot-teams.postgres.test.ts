import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import type { Actor, BotTeamDefinition } from "@rakazo/contracts";
import { asSystem, createDb, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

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
    const router = createRouter({ prisma, env: {} } as unknown as RouterDeps);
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
      await runAsTenant(other, async () => {
        expect(await client(other).list()).toMatchObject([{ id, canEdit: false }]);
        await expect(client(other).archive({ id, version, archived: true })).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      });
      await runAsTenant(outside, async () => {
        expect(await client(outside).list()).toEqual([]);
        await expect(
          client(outside).update({ id, version, definition: team }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      });
      await runAsTenant(actor, async () => {
        const changes = await Promise.allSettled(
          ["Alpha", "Beta"].map((name) =>
            api.update({ id, version, definition: { ...team, name } }),
          ),
        );
        expect(changes.filter((change) => change.status === "fulfilled")).toHaveLength(1);
        expect(changes.find((change) => change.status === "rejected")?.reason).toMatchObject({
          code: "CONFLICT",
        });
        const archived = await api.archive({ id, version: 2, archived: true });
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
        await db.user.update({ where: { id: actor.userId }, data: { labs: [] } });
        await expect(api.list()).rejects.toMatchObject({ code: "NOT_FOUND" });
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
