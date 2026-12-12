import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asSystem, loadRunHistoryMessages } from "@rakazo/db";
import { expect, it } from "vitest";
import { sessionCookieHeader } from "../../../../packages/testkit/src/index.js";
import { createApp } from "../app.js";

it.skipIf(process.env.VERIFY_DATABASE !== "1" || !process.env.DATABASE_URL)(
  "pins the roster once and joins delegated runs and their replies to the original request",
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "rakazo-team-test-"));
    const origin = "http://127.0.0.1:5173";
    const handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      signupsEnabled: "true",
      webOrigin: origin,
      authUrl: origin,
    });
    const db = asSystem(handles.prisma);
    try {
      const signup = await handles.app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          email: `team-${randomUUID()}@rakazo.test`,
          password: "test-password-123",
          name: "Test",
        }),
      });
      const cookie = sessionCookieHeader(signup);
      const call = async (procedure: string, json: unknown = {}) => {
        const response = await handles.app.request(`/rpc/${procedure}`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie, origin },
          body: JSON.stringify({ json }),
        });
        const body = await response.json();
        expect(response.status, JSON.stringify(body.json?.message)).toBe(200);
        return body.json;
      };
      await call("preferences/update", { labToggle: { feature: "bot_teams", enabled: true } });
      const members = [];
      for (const name of ["Editor", "Writer", "Reviewer"]) {
        const bot = await call("bots/create", {
          name,
          title: "",
          description: "",
          notifyOnFinish: true,
          computerMode: "team",
        });
        members.push({ botId: bot.id, role: name });
      }
      const definition = { name: "Editorial", members, peerLinks: [] };
      const { id, version } = await call("botTeams/create", {
        clientNonce: randomUUID(),
        definition,
      });
      const request = {
        id,
        version,
        text: "Message the bot named Writer saying prepare a summary",
        clientNonce: randomUUID(),
      };
      const [a, b] = await Promise.all([
        call("botTeams/start", request),
        call("botTeams/start", request),
      ]);
      expect(a.runId).toBe(b.runId);
      await call("botTeams/update", {
        id,
        version,
        definition: { ...definition, members: members.slice().reverse() },
      });
      await handles.awaitIdle?.();
      const executions = await db.botTeamExecution.findMany({
        where: { teamId: id },
        include: { steps: { include: { run: { include: { sourceMessage: true } } } } },
      });
      expect(executions).toHaveLength(1);
      const execution = executions[0]!;
      expect(execution.definition).toEqual(definition);
      const steps = execution.steps;
      const root = steps.find((s) => s.id === a.runId);
      expect(root?.run.botId).toBe(members[0]!.botId);
      const assigned = steps.find((s) => s.parentRunId === a.runId);
      expect(steps.map((s) => [s.run.trigger, s.run.status, s.run.error])).toEqual(
        expect.arrayContaining([["bot_message", "completed", null]]),
      );
      expect(assigned?.run.botId).toBe(members[1]!.botId);
      const returned = steps.find((s) => s.parentRunId === assigned?.id);
      expect(returned?.run.botId).toBe(members[0]!.botId);
      const sent = await db.message.findUniqueOrThrow({
        where: { id: returned!.run.sourceMessage!.replyToMessageId! },
      });
      expect(sent.runId).toBe(a.runId);
      expect(execution.deliveries).toBe(1);
      const earlier = await db.message.create({
        data: {
          threadId: root!.run.threadId,
          role: "user",
          blocks: [{ kind: "text", text: "A separate request" }],
          seq: 100000,
        },
      });
      const context = await loadRunHistoryMessages(db, returned!.run, 20, undefined, undefined, {
        teamExecutionId: execution.id,
      });
      expect(context.map((m) => m.id)).not.toContain(earlier.id);
      expect(context.map((m) => m.id)).toContain(root!.run.sourceMessageId);
      expect(await call("botTeams/start", request)).toMatchObject({
        executionId: execution.id,
        runId: a.runId,
      });
      const history = await call("botTeams/history", { teamId: id });
      expect(history).toMatchObject([
        { id: execution.id, status: "completed", version, goal: request.text },
      ]);
      const detail = await call("botTeams/execution", { id: execution.id });
      expect(detail.steps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: a.runId, instruction: request.text, parentRunId: null }),
          expect.objectContaining({ id: assigned!.id, parentRunId: a.runId, intent: "request" }),
          expect.objectContaining({
            id: returned!.id,
            parentRunId: assigned!.id,
            replyToMessageId: sent.id,
          }),
        ]),
      );
      expect(await call("botTeams/stop", { id: execution.id })).toEqual({ stopped: false });
    } finally {
      await handles.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
  60_000,
);
