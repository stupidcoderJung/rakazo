import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedAgentRuntime } from "@rakazo/adapters";
import { asSystem, loadRunHistoryMessages, readTeamPlan } from "@rakazo/db";
import { expect, it } from "vitest";
import { createApp } from "../app.js";

it.skipIf(process.env.VERIFY_DATABASE !== "1" || !process.env.DATABASE_URL)(
  "pins the roster once and joins delegated runs and their replies to the original request",
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "rakazo-team-test-"));
    const origin = "http://127.0.0.1:5173";
    const runtime = new ScriptedAgentRuntime();
    const handles = await createApp({
      runtime,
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
      expect(signup.ok).toBe(true);
      const cookie = signup.headers
        .getSetCookie()
        .map((part) => part.split(";")[0])
        .join("; ");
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
      const scripted = runtime.run.bind(runtime);
      const [lead, writer, designer] = definition.members.slice().reverse();
      const tasks = [
        { key: "article", botId: writer!.botId, purpose: "Write the text", deliverable: "Article" },
        { key: "cover", botId: designer!.botId, purpose: "Create the cover", deliverable: "Cover" },
        {
          key: "layout",
          botId: writer!.botId,
          purpose: "Combine the drafts",
          deliverable: "Newsletter",
          dependsOn: ["article", "cover"],
        },
      ];
      const allowed: string[] = [];
      runtime.run = async function* (input, context) {
        const tool = input.tools.find((t) => t.name === "message_bot");
        if (Object.hasOwn(tool?.inputSchema.properties ?? {}, "team_plan"))
          allowed.push(input.botId);
        if (input.botId !== lead!.botId) {
          yield* scripted(
            { ...input, script: [{ assistant: "Completed draft", complete: true }] },
            context,
          );
          return;
        }
        const receipt = await db.botTeamStep.findUniqueOrThrow({
          where: { id: input.runId },
          include: { execution: true },
        });
        const item = readTeamPlan(receipt.execution).tasks.find(
          (t) => t.attempts.at(-1)?.runId === receipt.parentRunId,
        );
        const team_plan = item
          ? { reviews: [{ key: item.key, attempt: 1, decision: "accept" }] }
          : { tasks };
        yield* scripted(
          {
            ...input,
            script: [
              {
                toolCalls: [{ name: "message_bot", args: { team_plan } }],
                complete: true,
                assistant: "Reviewed",
              },
            ],
          },
          context,
        );
      };
      const started = await call("botTeams/start", {
        id,
        version: 2,
        text: "Prepare a newsletter",
        clientNonce: randomUUID(),
      });
      await handles.awaitIdle?.();
      const flow = await call("botTeams/execution", { id: started.executionId });
      expect(flow.tasks).toHaveLength(3);
      expect(flow.tasks).toEqual(
        tasks.map((t) =>
          expect.objectContaining({
            key: t.key,
            acceptedRunId: expect.any(String),
            attempts: [{ runId: expect.any(String) }],
          }),
        ),
      );
      expect(flow.status).toBe("completed");
      expect(allowed).toHaveLength(4);
      expect(new Set(allowed)).toEqual(new Set([lead!.botId]));
    } finally {
      await handles.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
  60_000,
);
