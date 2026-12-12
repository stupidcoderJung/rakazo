import { randomUUID } from "node:crypto";
import { TEAM_CALL_LIMIT, TEAM_PROCESSING_MS } from "@rakazo/contracts";
import { asSystem, createDb, provisionMessagingIdentity, teamUsage } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { teamCallGuard } from "./team-limits.js";

it.skipIf(!process.env.DATABASE_URL || process.env.VERIFY_DATABASE !== "1")(
  "reserves a shared allowance across workers, including retries and interrupted calls",
  async () => {
    const db = createDb(process.env.DATABASE_URL!);
    const prisma = asSystem(db.prisma);
    const { spaceId, userId } = await provisionMessagingIdentity(prisma, {
      provider: "fixture",
      address: `usage-${randomUUID()}`,
    });
    const common = { spaceId, userId };
    try {
      const bots = await Promise.all(
        ["Lead", "Writer"].map((name) =>
          prisma.bot.create({
            data: { ...common, name, color: "ink", thread: { create: common } },
            include: { thread: true },
          }),
        ),
      );
      const runs = await Promise.all(
        bots.map(async (b) => {
          const source = { ...common, botId: b.id, threadId: b.thread!.id, status: "running" };
          const task = await prisma.task.create({ data: { ...source, prompt: "Review" } });
          return prisma.run.create({
            data: {
              ...source,
              taskId: task.id,
              trigger: "user",
              leaseOwner: "worker",
              leaseFence: 1,
              leaseExpiresAt: new Date(Date.now() + 600000),
            },
          });
        }),
      );
      const definition = {
        name: "Team",
        members: bots.map((b) => ({ botId: b.id, role: b.name })),
        peerLinks: [],
      };
      const team = await prisma.botTeam.create({
        data: { definition, clientNonce: randomUUID(), spaceId, createdByUserId: userId },
      });
      const { id } = await prisma.botTeamExecution.create({
        data: {
          ...common,
          version: 1,
          definition,
          teamId: team.id,
          budgetCents: 10,
          steps: { create: runs.map((r) => ({ id: r.id })) },
        },
      });
      const call = {
        provider: "fixture",
        modelId: "fixture",
        inputTokensEstimate: 30,
        maxOutputTokens: 40,
        maxCostUsd: 0.06,
      };
      const guard = (index = 0, fence = 1) =>
        teamCallGuard(prisma, {
          ...common,
          runId: runs[index]!.id,
          executionId: id,
          workerId: "worker",
          fence,
        });
      const calls = () => prisma.botTeamCall.findMany({ where: { executionId: id } });
      const resume = () =>
        prisma.botTeamExecution.update({
          where: { id },
          data: { pausedAt: null, limitReason: null },
        });
      const reason = async () =>
        (await prisma.botTeamExecution.findUniqueOrThrow({ where: { id } })).limitReason;
      await expect(guard(0, 2).wrap().beforeCall(call)).rejects.toThrow("authorized");
      const admit = () => Promise.allSettled([0, 1].map((i) => guard(i).wrap().beforeCall(call)));
      expect((await admit()).filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await reason()).toBe("budget");
      const [held] = await calls();
      expect(teamUsage(await calls())).toMatchObject({ heldUsd: 0.06, missing: 1, calls: 1 });
      const receipt = {
        inputTokens: 10,
        outputTokens: 5,
        costUsd: 0.02,
        costSource: "provider-reported",
      };
      const observer = guard(runs.findIndex((r) => r.id === held!.runId)).wrap();
      await observer.afterCall(held!.id, receipt);
      await observer.afterCall(held!.id, { ...receipt, costUsd: 0.9 });
      expect(teamUsage(await calls())).toMatchObject({
        heldUsd: 0,
        confirmedUsd: 0.02,
        tokens: 15,
      });
      await resume();
      const inner = {
        beforeCall: vi.fn(async () => "inner"),
        afterCall: vi.fn(async () => ({ ...receipt, costSource: "estimate", costUsd: 0.05 })),
        maximumCharge: () => 0.08,
        onRequestId: vi.fn(),
      };
      const combined = guard(1).wrap(inner);
      const reservation = await combined.beforeCall(call);
      await combined.onRequestId!(reservation, "request");
      expect(inner.onRequestId).toHaveBeenCalledWith("inner", "request");
      await combined.afterCall(reservation, receipt);
      expect(teamUsage(await calls())).toMatchObject({
        estimatedUsd: 0.05,
        confirmedUsd: 0.02,
        calls: 2,
        tokens: 30,
      });
      const noPrice = guard().wrap();
      await expect(noPrice.beforeCall({ ...call, maxCostUsd: undefined })).rejects.toThrow();
      expect(await reason()).toBe("pricing");
      await resume();
      const noFunds = guard().wrap({
        ...inner,
        maximumCharge: () => 0.01,
        beforeCall: async () => {
          throw new Error("billing blocked");
        },
      });
      await expect(noFunds.beforeCall(call)).rejects.toThrow("billing blocked");
      expect(await calls()).toHaveLength(2);
      const unknown = await observer.beforeCall({ ...call, maxCostUsd: 0.03 });
      await observer.afterCall(unknown, { inputTokens: null, outputTokens: null });
      expect(teamUsage(await calls())).toMatchObject({ heldUsd: 0.03, missing: 1, calls: 3 });
      await expect(observer.beforeCall({ ...call, maxCostUsd: 0.01 })).rejects.toThrow();
      await prisma.botTeamExecution.update({
        where: { id },
        data: { budgetCents: null, limitReason: null, pausedAt: null },
      });
      await prisma.botTeamCall.createMany({
        data: Array.from({ length: TEAM_CALL_LIMIT - 4 }, () => ({
          executionId: id,
          runId: runs[0]!.id,
          heldMicros: 0n,
        })),
      });
      expect((await admit()).filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await calls()).toHaveLength(TEAM_CALL_LIMIT);
      expect(await reason()).toBe("calls");
      await resume();
      await prisma.botTeamCall.deleteMany({ where: { executionId: id } });
      await prisma.attempt.create({
        data: {
          runId: runs[0]!.id,
          fence: 0,
          status: "completed",
          startedAt: new Date(Date.now() - TEAM_PROCESSING_MS - 1000),
          finishedAt: new Date(),
        },
      });
      await expect(guard(1).wrap().beforeCall(call)).rejects.toThrow();
      expect(await reason()).toBe("time");
      expect(await calls()).toEqual([]);
    } finally {
      await prisma.space.delete({ where: { id: spaceId } });
      await prisma.user.delete({ where: { id: userId } });
      await db.pool.end();
    }
  },
  30000,
);
