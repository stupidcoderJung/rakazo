import { randomUUID } from "node:crypto";
import type { BackgroundJob } from "@rakazo/adapter-kit";
import { TeamPlanChangeSchema } from "@rakazo/contracts";
import { toolEffectIdempotencyKey } from "@rakazo/core/node/approval-effect-key";
import {
  asSystem,
  createDb,
  createThreadEvents,
  readTeamPlan,
  storedMessageBlocks,
} from "@rakazo/db";
import { expect, it } from "vitest";
import { messageBot } from "../../messaging/bot-messages.js";
import { priorTeamAction, teamToolAllowed } from "./team-effects.js";
import { applyTeamPlan } from "./team-plan.js";

it.skipIf(!process.env.DATABASE_URL || process.env.VERIFY_DATABASE !== "1")(
  "validates plans, atomically joins reviewed results and isolates revised attempts",
  async () => {
    const db = createDb(process.env.DATABASE_URL!, { encryptContent: true });
    const prisma = asSystem(db.prisma);
    const userId = randomUUID(),
      spaceId = randomUUID(),
      organizationId = randomUUID();
    const jobs: BackgroundJob[] = [];
    const common = { spaceId, userId };
    const createBot = (name: string) =>
      prisma.bot.create({
        data: { name, ...common, color: "ink", thread: { create: common } },
        include: { thread: true },
      });
    try {
      await prisma.user.create({
        data: { id: userId, email: `${userId}@rakazo.test`, name: "Test" },
      });
      await prisma.organization.create({
        data: { id: organizationId, slug: organizationId, name: "Example", createdAt: new Date() },
      });
      await prisma.space.create({ data: { id: spaceId, organizationId, name: "News" } });
      await prisma.member.create({
        data: { id: randomUUID(), userId, organizationId, role: "owner", createdAt: new Date() },
      });
      const membership = {
        id: randomUUID(),
        ...common,
        organizationId,
        role: "owner",
        createdAt: new Date(),
      };
      await prisma.spaceMember.create({ data: membership });
      const [lead, writer, artist, editor] = await Promise.all([
        createBot("Lead"),
        createBot("Writer"),
        createBot("Designer"),
        createBot("Editor"),
      ]);
      const source = { ...common, threadId: lead.thread!.id, botId: lead.id, status: "running" };
      const task = await prisma.task.create({ data: { ...source, prompt: "Newsletter" } });
      const run = await prisma.run.create({
        data: { ...source, taskId: task.id, trigger: "user", leaseOwner: "worker", leaseFence: 1 },
      });
      const definition = {
        name: "News",
        members: [lead, writer, artist, editor].map((b) => ({ botId: b.id, role: b.name })),
        peerLinks: [],
      };
      const team = await prisma.botTeam.create({
        data: { spaceId, createdByUserId: userId, clientNonce: randomUUID(), definition },
      });
      const execution = await prisma.botTeamExecution.create({
        data: {
          teamId: team.id,
          ...common,
          version: 1,
          definition,
          steps: { create: { id: run.id } },
        },
      });
      const deps = {
        prisma,
        events: createThreadEvents(prisma),
        jobs: {
          enqueue: async (job: BackgroundJob) => {
            jobs.push(job);
          },
          enqueueIn: async () => undefined,
          enqueueManyIn: async () => undefined,
          cancelIn: async () => undefined,
          cancel: async () => undefined,
          close: async () => undefined,
        },
        runLease: { runId: run.id, owner: "worker", fence: 1 },
      };
      const submit = (args: unknown, key: string = randomUUID()) =>
        applyTeamPlan(
          deps,
          { ...run, teamStep: { execution } },
          lead,
          TeamPlanChangeSchema.parse(args),
          key,
        );
      const read = async () =>
        readTeamPlan(
          await prisma.botTeamExecution.findUniqueOrThrow({ where: { id: execution.id } }),
        );
      const item = (key: string, botId: string, dependsOn: string[] = []) => ({
        key,
        botId,
        dependsOn,
        purpose: key,
        deliverable: "a short draft",
      });
      const article = item("article", writer.id);
      const cover = item("cover", artist.id);
      const combine = item("combine", editor.id, ["article", "cover"]);
      for (const tasks of [
        [combine],
        [article, article],
        [article, { ...cover, botId: lead.id }],
        [
          { ...article, dependsOn: ["cover"] },
          { ...cover, dependsOn: ["article"] },
        ],
        [article, { ...cover, requiredTools: ["unknown_tool"] }],
      ]) {
        await expect(submit({ tasks })).rejects.toMatchObject({ kind: "BAD_REQUEST" });
      }
      expect(jobs).toHaveLength(0);
      const request = { tasks: [combine, article, cover] };
      const first = await Promise.all([submit(request, "initial"), submit(request, "initial")]);
      expect(first[0]).toEqual(first[1]);
      expect(jobs).toHaveLength(2);
      // The previous process committed, but died before acknowledging the call.
      await prisma.run.update({
        where: { id: run.id },
        data: {
          leaseOwner: "replacement",
          leaseFence: 2,
          leaseExpiresAt: new Date(Date.now() + 120000),
        },
      });
      await expect(submit({ tasks: [item("late", writer.id)] })).rejects.toMatchObject({
        kind: "CONFLICT",
      });
      deps.runLease.owner = "replacement";
      deps.runLease.fence = 2;
      expect(await submit(request, "initial")).toEqual(first[0]);
      expect(jobs).toHaveLength(2);
      expect((await read()).tasks.every((t) => t.required)).toBe(true);
      expect(
        TeamPlanChangeSchema.safeParse({ tasks: [{ ...article, required: false }] }).success,
      ).toBe(false);
      const raw = await prisma.$queryRaw<
        { sealed: boolean }[]
      >`SELECT jsonb_exists(plan,'$sealed') AS sealed FROM bot_team_executions WHERE id=${execution.id}`;
      expect(raw[0]?.sealed).toBe(true);
      const finish = async (key: string, text: string) => {
        const current = (await read()).tasks.find((t) => t.key === key)!;
        const id = current.attempts.at(-1)!.runId;
        const child = await prisma.run.update({
          where: { id },
          data: { status: "completed", completedAt: new Date() },
          include: { bot: true, teamStep: { include: { execution: true } } },
        });
        const answer = await messageBot(
          deps,
          child,
          child.bot,
          { message: text, bot_id: lead.id, intent: "result", deliveryKey: `test:${id}` },
          { returnFrom: "ended" },
        );
        expect(answer.ok).toBe(true);
        return id;
      };
      const review = (key: string, attempt: number, decision = "accept") => ({
        reviews: [{ key, attempt, decision, reason: "Check sources" }],
      });
      const coverRun = await finish("cover", "approved artwork");
      const previous = await finish("article", "old material");
      await submit(review("article", 1, "revise"));
      await expect(submit(review("article", 1))).rejects.toMatchObject({ kind: "BAD_REQUEST" });
      const accepted = await finish("article", "checked copy");
      await Promise.all([submit(review("cover", 1)), submit(review("article", 2))]);
      const plan = await read();
      expect(plan.tasks.find((t) => t.key === "cover")).toMatchObject({
        acceptedRunId: coverRun,
        attempts: [{ runId: coverRun }],
      });
      expect(plan.tasks.find((t) => t.key === "article")).toMatchObject({
        acceptedRunId: accepted,
        attempts: [{ runId: previous }, { runId: accepted }],
      });
      const joined = plan.tasks.find((t) => t.key === "combine")!;
      expect(joined.attempts).toHaveLength(1);
      const final = await prisma.run.findUniqueOrThrow({
        where: { id: joined.attempts[0]!.runId },
        include: { sourceMessage: true },
      });
      const incoming = storedMessageBlocks(final.sourceMessage!).find(
        (block) => block.kind === "bot_message_received",
      );
      expect(incoming?.text).toContain("checked copy");
      expect(incoming?.text).toContain("approved artwork");
      expect(incoming?.text).not.toContain("old material");
      expect(
        (await prisma.botTeamExecution.findUniqueOrThrow({ where: { id: execution.id } }))
          .deliveries,
      ).toBe(4);
      // Two requests to the same bot may finish in the opposite order across workers.
      await submit({ tasks: [item("opening", writer.id), item("closing", writer.id)] });
      for (const key of ["closing", "opening"]) {
        const id = await finish(key, key);
        await finish(key, key);
        const replies = await prisma.botTeamStep.findMany({
          where: { executionId: execution.id, parentRunId: id },
          select: { run: { select: { sourceMessage: true } } },
        });
        expect(replies).toHaveLength(1);
        const reply = replies[0]!.run.sourceMessage!;
        const original = await prisma.message.findUniqueOrThrow({
          where: { id: reply.replyToMessageId! },
        });
        expect(storedMessageBlocks(original)).toEqual([
          expect.objectContaining({
            kind: "bot_message_sent",
            text: expect.stringContaining(`Task ${key}:`),
          }),
        ]);
      }
      const previousCall = { ticket: "example", body: "Ready" };
      const saved = await prisma.externalEffect.create({
        data: {
          spaceId,
          runId: previous,
          kind: "ticket_comment",
          request: previousCall,
          status: "completed",
          result: { id: "first-post" },
          idempotencyKey: toolEffectIdempotencyKey(previous, "ticket_comment", previousCall),
        },
      });
      const latest = await prisma.run.findUniqueOrThrow({
        where: { id: accepted },
        include: { teamStep: { include: { execution: true } } },
      });
      const receipt = (args: Record<string, unknown>, request: unknown = args) =>
        priorTeamAction(prisma, latest, "ticket_comment", args, request, 0);
      expect(await receipt(previousCall)).toBe("completed");
      expect(await receipt({ ...previousCall, body: "Changed" })).toBe("changed");
      expect(await receipt(previousCall, { ...previousCall, revision: 2 })).toBe("changed");
      await prisma.externalEffect.update({
        where: { id: saved.id },
        data: { status: "uncertain" },
      });
      expect(await receipt(previousCall)).toBe("unknown");
      await prisma.externalEffect.update({
        where: { id: saved.id },
        data: { status: "completed" },
      });
      await prisma.externalEffect.create({
        data: {
          spaceId,
          runId: accepted,
          kind: "ticket_comment",
          idempotencyKey: toolEffectIdempotencyKey(accepted, "ticket_comment", { body: "check" }),
          request: { body: "check" },
          status: "uncertain",
        },
      });
      expect(await receipt(previousCall)).toBe("unknown");
      const prior = await read();
      const extra = { tasks: [item("extra", writer.id)] };
      await prisma.bot.update({ where: { id: writer.id }, data: { archivedAt: new Date() } });
      await expect(submit(extra)).rejects.toMatchObject({ kind: "BAD_REQUEST" });
      await prisma.bot.update({ where: { id: writer.id }, data: { archivedAt: null } });
      await prisma.bot.update({ where: { id: lead.id }, data: { archivedAt: new Date() } });
      await expect(submit(extra)).rejects.toMatchObject({ kind: "CONFLICT" });
      await prisma.bot.update({ where: { id: lead.id }, data: { archivedAt: null } });
      const scoped = { ...run, teamStep: { execution } };
      expect(await teamToolAllowed(prisma, scoped, "message_bot", "worker", 1)).toBe(false);
      expect(await teamToolAllowed(prisma, scoped, "message_bot", "replacement", 2)).toBe(true);
      await prisma.spaceMember.delete({ where: { id: membership.id } });
      expect(await teamToolAllowed(prisma, scoped, "message_bot", "replacement", 2)).toBe(false);
      await expect(submit(extra)).rejects.toMatchObject({ kind: "CONFLICT" });
      expect(await read()).toEqual(prior);
      await prisma.spaceMember.create({ data: membership });
      await prisma.botTeamExecution.update({
        where: { id: execution.id },
        data: { stoppedAt: new Date() },
      });
      await expect(submit({ tasks: [item("extra", writer.id)] })).rejects.toMatchObject({
        kind: "CONFLICT",
      });
    } finally {
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  },
  60000,
);
