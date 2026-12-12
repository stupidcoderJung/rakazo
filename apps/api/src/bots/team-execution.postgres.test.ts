import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedAgentRuntime } from "@rakazo/adapters";
import { requestGraph, teamGraph, teamTransfers } from "@rakazo/core";
import {
  asSystem,
  loadRunHistoryMessages,
  readTeamPlan,
  teamTicketRows,
  toTicketDto,
} from "@rakazo/db";
import { expect, it, vi } from "vitest";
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
    const notices = vi.spyOn(handles.notifications, "send").mockResolvedValue(undefined);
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
      const call = async (procedure: string, json: unknown = {}, status = 200) => {
        const response = await handles.app.request(`/rpc/${procedure}`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie, origin },
          body: JSON.stringify({ json }),
        });
        const body = await response.json();
        expect(response.status, JSON.stringify(body.json?.message)).toBe(status);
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
      let waitOnCover = false;
      let unavailableTool = false;
      let reporting = false;
      const unexpectedCalls: string[] = [];
      runtime.run = async function* (input, context) {
        if (unavailableTool && input.botId !== lead!.botId) unexpectedCalls.push(input.runId);
        const tool = input.tools.find((t) => t.name === "message_bot");
        if (Object.hasOwn(tool?.inputSchema.properties ?? {}, "team_plan"))
          allowed.push(input.botId);
        if (reporting && input.botId === writer!.botId) {
          const step = await db.botTeamStep.findUniqueOrThrow({
            where: { id: input.runId },
            include: { execution: true },
          });
          if (!step.parentRunId && waitOnCover) {
            yield* scripted({ ...input, script: [{ ask: { text: "Which issue?" } }] }, context);
            return;
          }
          const assigned = readTeamPlan(step.execution).tasks.some(
            (t) => t.attempts[0]?.runId === input.runId,
          );
          const reversing = readTeamPlan(step.execution).partners?.length;
          const toolCalls = assigned
            ? [
                {
                  name: "message_bot",
                  args: { intent: "request", bot_id: designer!.botId, message: "Draw the cover" },
                },
                ...(reversing
                  ? [
                      {
                        name: "message_bot",
                        args: {
                          intent: "request",
                          bot_id: lead!.botId,
                          message: "Return this task",
                        },
                      },
                    ]
                  : []),
              ]
            : [];
          yield* scripted(
            {
              ...input,
              script: [
                {
                  assistant: assigned ? "Waiting for the cover" : "Collected the artwork",
                  toolCalls,
                  complete: true,
                },
              ],
            },
            context,
          );
          return;
        }
        if (waitOnCover && input.botId === designer!.botId) {
          yield* scripted(
            { ...input, script: [{ ask: { text: "Which photo should I use?" } }] },
            context,
          );
          return;
        }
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
        if (!item && readTeamPlan(receipt.execution).workflowVersion) {
          yield* scripted(
            { ...input, script: [{ assistant: "Working", complete: true }] },
            context,
          );
          return;
        }
        const team_plan = item
          ? { reviews: [{ key: item.key, attempt: item.attempts.length, decision: "accept" }] }
          : {
              tasks: reporting
                ? [tasks[0]]
                : unavailableTool
                  ? [{ ...tasks[0], requiredTools: ["ticket_get"] }]
                  : tasks,
            };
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
      const publicTitle = "Weekly edition";
      const boardRequest = {
        id,
        version: 2,
        text: "Private notes",
        clientNonce: randomUUID(),
        ticket: { title: publicTitle },
      };
      await call("botTeams/start", boardRequest, 403);
      await call("preferences/update", { labToggle: { feature: "board", enabled: true } });
      const spaceBoard = await call("boards/get");
      const assignedTicket = await db.ticket.create({
        data: {
          boardId: spaceBoard.id,
          spaceId: execution.spaceId,
          number: 50,
          title: "A different request",
          assigneeBotId: lead!.botId,
          createdByUserId: execution.userId,
        },
      });
      await call("botTeams/start", { ...boardRequest, ticket: { id: assignedTicket.id } }, 409);
      expect(await db.botTeamExecution.count({ where: { teamId: id } })).toBe(1);
      const started = await call("botTeams/start", {
        ticket: { title: publicTitle },
        id,
        version: 2,
        text: "Prepare a newsletter",
        clientNonce: randomUUID(),
      });
      await handles.awaitIdle?.();
      const flow = await call("botTeams/execution", { id: started.executionId });
      const board = (await call("tickets/list", { status: "review" })).tickets;
      expect(board).toMatchObject([
        {
          title: publicTitle,
          description: null,
          assigneeBotId: null,
          teamManaged: true,
          teamRequestId: flow.id,
        },
      ]);
      expect(JSON.stringify(board)).not.toContain("Prepare a newsletter");
      const linked = board[0].id;
      const ticketRow = await db.ticket.findUniqueOrThrow({ where: { id: linked } });
      const [shared] = await teamTicketRows(db, execution.spaceId, [ticketRow], "another-member");
      expect(toTicketDto(shared!, spaceBoard.ticketPrefix).teamRequestId).toBeUndefined();
      await call("tickets/update", { id: linked, assigneeBotId: designer!.botId }, 400);
      await call("tickets/move", { id: linked, status: "done" }, 400);
      expect(flow.tasks).toHaveLength(3);
      const graph = teamGraph(flow.steps, flow.tasks);
      const article = graph.find((n) => n.task?.key === "article")!;
      const layout = graph.find((n) => n.task?.key === "layout")!;
      const [transfer] = teamTransfers(article, layout);
      expect(transfer?.text).toBeTruthy();
      expect(layout.step.instruction).toContain(transfer!.text);
      expect(
        teamTransfers(article, { ...layout, step: { ...layout.step, sourceMessageId: null } }),
      ).toEqual([]);
      expect(flow.tasks).toEqual(
        tasks.map((t) =>
          expect.objectContaining({
            key: t.key,
            acceptedRunId: expect.any(String),
            attempts: [expect.objectContaining({ runId: expect.any(String) })],
          }),
        ),
      );
      expect(flow.status).toBe("completed");
      expect(await call("botTeams/history", { teamId: id, status: "failed", days: 7 })).toEqual([]);
      expect(
        await call("botTeams/history", { teamId: id, status: "completed", days: 30 }),
      ).toHaveLength(2);
      expect(flow.usage).toMatchObject({ calls: 7, tokens: 364, confirmedUsd: 0, missing: 0 });
      expect(flow.processingMs).toBeGreaterThan(0);
      expect(flow.deliveries).toBe(3);
      expect(flow.steps.every((s: { usage: { calls: number } }) => s.usage.calls === 1)).toBe(true);
      const delivered = notices.mock.calls.filter(
        ([message]) => message.teamExecutionId === flow.id,
      );
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.[0]).toMatchObject({
        kind: "completion",
        teamStepId: expect.any(String),
        botId: lead!.botId,
      });
      expect(delivered[0]?.[0].body).not.toContain("Reviewed");
      expect(allowed).toHaveLength(4);
      expect(new Set(allowed)).toEqual(new Set([lead!.botId]));
      const decide = (
        view: { id: string; revision: number },
        operation: unknown,
        clientNonce = randomUUID(),
      ) =>
        call("botTeams/decide", { id: view.id, revision: view.revision, operation, clientNonce });
      const inspect = async (executionId: string) => {
        await handles.awaitIdle?.();
        return call("botTeams/execution", { id: executionId });
      };
      const change = {
        action: "change",
        key: "article",
        purpose: "Include sources",
        botId: designer!.botId,
      };
      const nonce = randomUUID();
      const replies = await Promise.all([decide(flow, change, nonce), decide(flow, change, nonce)]);
      expect(replies[0]).toEqual(replies[1]);
      const updated = await inspect(flow.id);
      expect(updated.tasks[0]).toMatchObject({ botId: designer!.botId, purpose: change.purpose });
      expect(updated.tasks[0].attempts).toHaveLength(2);
      expect(updated.tasks[1]).toEqual(flow.tasks[1]);
      expect(updated.tasks[2].attempts).toHaveLength(2);
      expect(updated.decisions).toHaveLength(1);
      await decide(updated, { action: "confirm" });
      expect((await inspect(flow.id)).confirmedAt).toBeTruthy();
      expect(await call("tickets/get", { id: linked })).toMatchObject({
        status: "done",
        completedAt: expect.any(String),
      });
      expect((await call("tickets/list", { scope: "open" })).tickets).not.toContainEqual(
        expect.objectContaining({ id: linked }),
      );
      await db.ticket.update({ where: { id: assignedTicket.id }, data: { assigneeBotId: null } });
      expect((await call("tickets/list", { forTeam: true })).tickets).toMatchObject([
        { id: assignedTicket.id },
      ]);
      waitOnCover = true;
      const waiting = await call("botTeams/start", {
        ticket: { id: assignedTicket.id },
        id,
        version: 2,
        text: "Another issue",
        sourceExecutionId: flow.id,
        clientNonce: randomUUID(),
      });
      const withQuestion = await inspect(waiting.executionId);
      expect(await call("tickets/get", { id: assignedTicket.id })).toMatchObject({
        status: "blocked",
        teamRequestId: withQuestion.id,
      });
      await call("preferences/update", { labToggle: { feature: "board", enabled: false } });
      expect(withQuestion.sourceExecutionId).toBe(flow.id);
      expect(withQuestion.confirmedAt).toBeUndefined();
      expect(withQuestion.decisions).toBeUndefined();
      expect(withQuestion.tasks[0].acceptedRunId).toBeTruthy();
      const questions = notices.mock.calls.filter(
        ([message]) => message.teamExecutionId === waiting.executionId,
      );
      expect(questions).toHaveLength(1);
      expect(questions[0]?.[0]).toMatchObject({
        kind: "help",
        teamStepId: withQuestion.tasks[1].attempts[0].runId,
      });
      expect(questions[0]?.[0].body).not.toContain("Which photo");
      expect(withQuestion.tasks[2].attempts).toHaveLength(0);
      await decide(withQuestion, { action: "pause" });
      const paused = await inspect(waiting.executionId);
      expect(paused.pausedAt).toBeTruthy();
      await decide(paused, { action: "resume" });
      const resumed = await inspect(waiting.executionId);
      expect(resumed.pausedAt).toBeUndefined();
      await decide(resumed, { action: "pause", key: "layout" });
      const pausedLayout = await inspect(waiting.executionId);
      expect(pausedLayout.tasks[2].paused).toBe(true);
      await decide(pausedLayout, { action: "stop", key: "cover" });
      const stopped = await inspect(waiting.executionId);
      expect(stopped.tasks[1].stopped).toBe(true);
      expect(stopped.tasks[1].skipped).toBeUndefined();
      expect(stopped.tasks[2].attempts).toHaveLength(0);
      const retry = { action: "retry", key: "cover" };
      const retryNonce = randomUUID();
      const priorRunId = stopped.tasks[1].attempts[0].runId;
      const external = await db.externalEffect.create({
        data: {
          spaceId: execution.spaceId,
          runId: priorRunId,
          kind: "ticket_comment",
          request: { ticket: "example" },
          status: "uncertain",
          idempotencyKey: randomUUID(),
        },
      });
      await call(
        "botTeams/decide",
        { id: stopped.id, revision: stopped.revision, operation: retry, clientNonce: retryNonce },
        409,
      );
      const unknown = await inspect(stopped.id);
      expect(unknown.steps).toContainEqual(
        expect.objectContaining({ id: priorRunId, outcomeUnknown: true }),
      );
      expect(unknown.tasks[1].attempts).toHaveLength(1);
      await db.externalEffect.update({
        where: { id: external.id },
        data: { status: "completed", result: { id: "verified" } },
      });
      const retryResponses = await Promise.all([
        decide(stopped, retry, retryNonce),
        decide(stopped, retry, retryNonce),
      ]);
      expect(retryResponses[0]).toEqual(retryResponses[1]);
      const retried = await inspect(waiting.executionId);
      expect(retried.tasks[1].attempts).toHaveLength(2);
      expect(retried.tasks[1].attempts[1].retryOf).toBe(priorRunId);
      expect(retried.tasks[0]).toEqual(withQuestion.tasks[0]);
      expect(retried.tasks[2].attempts).toHaveLength(0);
      await decide(retried, { action: "skip", key: "cover" });
      const released = await inspect(waiting.executionId);
      expect(released.tasks[1].skipped).toBe(true);
      expect(released.tasks[2].attempts).toHaveLength(0);
      await decide(released, { action: "resume", key: "layout" });
      const skipped = await inspect(waiting.executionId);
      expect(skipped.tasks[0]).toEqual(withQuestion.tasks[0]);
      expect(skipped.tasks[1]).toMatchObject({ required: false, skipped: true });
      expect(skipped.tasks[1].skipped).toBe(true);
      expect(skipped.tasks[2].attempts).toHaveLength(1);
      expect(skipped.tasks[2].acceptedRunId).toBeTruthy();
      expect(skipped.status).toBe("completed");
      // Exercise a real worker hold before dispatch, then resume the very same run.
      waitOnCover = false;
      const draft = {
        teamId: id,
        revision: 0,
        publish: false,
        draft: { tasks: [{ ...tasks[0], botId: "", purpose: "" }] },
      };
      expect(await call("botTeams/saveWorkflow", draft)).toMatchObject({ revision: 1 });
      await call("botTeams/saveWorkflow", draft, 409);
      await call("botTeams/saveWorkflow", { ...draft, publish: true, revision: 1 }, 400);
      const publish = {
        ...draft,
        publish: true,
        revision: 1,
        draft: { tasks: tasks.map((t, i) => ({ ...t, useGoal: i === 0 })) },
      };
      expect(await call("botTeams/saveWorkflow", publish)).toEqual({ revision: 2, version: 1 });
      expect(
        await call("botTeams/saveWorkflow", {
          ...publish,
          revision: 2,
          draft: { tasks: [tasks[0]] },
        }),
      ).toEqual({ revision: 3, version: 2 });
      const published = await call("botTeams/workflow", { teamId: id, version: 1 });
      expect(published.versions).toEqual([2, 1]);
      expect(published.draft.tasks).toHaveLength(1);
      expect(published.published.tasks).toHaveLength(3);
      const flowRequest = {
        id,
        version: 2,
        workflowVersion: 1,
        text: "A private request topic",
        clientNonce: randomUUID(),
      };
      await call("botTeams/start", { ...flowRequest, workflowVersion: 3 }, 404);
      const predefined = await call("botTeams/start", flowRequest);
      const finished = await inspect(predefined.executionId);
      expect(finished.workflowVersion).toBe(1);
      expect(finished.tasks).toHaveLength(3);
      expect(
        finished.tasks.every(
          (t: { attempts: unknown[]; acceptedRunId?: string }) =>
            t.attempts.length === 1 && t.acceptedRunId,
        ),
      ).toBe(true);
      const instruction = (index: number) =>
        finished.steps.find((s: { id: string }) => s.id === finished.tasks[index].attempts[0].runId)
          ?.instruction;
      expect(instruction(0)).toContain(flowRequest.text);
      expect(instruction(1)).not.toContain(flowRequest.text);
      const sealed = await db.$queryRaw<
        { sealed: boolean }[]
      >`SELECT jsonb_exists(plan,'$sealed') AS sealed FROM bot_team_flows WHERE "teamId"=${id}`;
      expect(sealed.map((r) => r.sealed)).toEqual([true, true, true]);
      const routine = await db.routine.create({
        data: {
          spaceId: execution.spaceId,
          userId: execution.userId,
          botId: lead!.botId,
          name: "Editorial calendar",
          prompt: "Write a brief",
          crons: ["0 9 * * *"],
          timezone: "Asia/Seoul",
        },
      });
      const link = {
        routineId: routine.id,
        updatedAt: routine.updatedAt.toISOString(),
        schedule: { teamId: id, teamVersion: 2, workflowVersion: 1 },
      };
      await call(
        "botTeams/schedule",
        { ...link, schedule: { ...link.schedule, workflowVersion: 999 } },
        404,
      );
      await call("botTeams/schedule", link);
      const schedules = await call("botTeams/schedules", { teamId: id });
      expect(schedules).toEqual([
        expect.objectContaining({
          name: routine.name,
          timezone: routine.timezone,
          schedule: { ...link.schedule, parallel: false },
        }),
      ]);
      await call("botTeams/schedule", { ...link, schedule: null }, 409);
      await call("botTeams/schedule", {
        ...link,
        updatedAt: schedules[0].updatedAt,
        schedule: null,
      });
      expect((await call("botTeams/schedules", { teamId: id }))[0].schedule).toBeNull();
      // A choice with a missing value must not imply approval or dispatch either branch.
      const paths = [
        { ...tasks[0], criterion: { kind: "choice", question: "Include a photo?" } },
        { ...tasks[1], dependsOn: ["article"], when: { key: "article", yes: true } },
        { ...tasks[1], key: "title", dependsOn: ["article"], when: { key: "article", yes: false } },
        { ...tasks[2], dependsOn: ["title", "cover"] },
      ];
      await call("botTeams/saveWorkflow", { ...publish, revision: 3, draft: { tasks: paths } });
      const fork = await call("botTeams/start", {
        ...flowRequest,
        clientNonce: randomUUID(),
        workflowVersion: 3,
      });
      const asking = await inspect(fork.executionId);
      expect(asking.tasks[0].choicePending).toBe(true);
      expect(asking.deliveries).toBe(1);
      const answer = { action: "no", key: "article" };
      const answerNonce = randomUUID();
      await decide(asking, answer, answerNonce);
      await decide(asking, answer, answerNonce);
      const joined = await inspect(fork.executionId);
      expect(joined.status).toBe("completed");
      expect(joined.tasks[1]).toMatchObject({ skipped: true, pathSkipped: true, attempts: [] });
      expect(joined.tasks[2].attempts).toHaveLength(1);
      expect(joined.tasks[3].attempts[0].inputs).toEqual([
        expect.objectContaining({ key: "title" }),
      ]);
      expect(joined.deliveries).toBe(3);
      const repeat = [
        {
          ...tasks[0],
          criterion: { kind: "choice", question: "Ready?", repeatFrom: "article", limit: 3 },
        },
      ];
      await call("botTeams/saveWorkflow", { ...publish, revision: 4, draft: { tasks: repeat } });
      const cycle = await call("botTeams/start", {
        ...flowRequest,
        clientNonce: randomUUID(),
        workflowVersion: 4,
      });
      let view = await inspect(cycle.executionId);
      for (let i = 1; i <= 3; i++) {
        expect(view.tasks[0]).toMatchObject({ round: i, choicePending: true });
        await decide(view, answer);
        view = await inspect(cycle.executionId);
      }
      expect(view.tasks[0]).toMatchObject({ exhausted: true, decisionReason: "Ready?" });
      expect(view.deliveries).toBe(3);
      await call(
        "botTeams/decide",
        { id: view.id, revision: view.revision, operation: answer, clientNonce: randomUUID() },
        409,
      );
      await decide(view, { action: "accept", key: "article" });
      expect((await inspect(view.id)).status).toBe("completed");
      reporting = true;
      const hierarchy = await call("botTeams/create", {
        clientNonce: randomUUID(),
        definition: {
          ...definition,
          members: [lead, writer, { ...designer, managerId: writer!.botId }],
        },
      });
      const delegated = await call("botTeams/start", {
        id: hierarchy.id,
        version: 1,
        text: "Design an issue",
        clientNonce: randomUUID(),
      });
      const grouped = await inspect(delegated.executionId);
      expect(grouped.steps.map((s: { botId: string }) => s.botId)).toEqual([
        lead!.botId,
        writer!.botId,
        designer!.botId,
        writer!.botId,
        lead!.botId,
      ]);
      expect(grouped.deliveries).toBe(2);
      const levels = teamGraph(grouped.steps, grouped.tasks);
      expect(levels.map((n) => n.level)).toEqual([0, 1, 2, 3, 4]);
      expect(teamTransfers(levels[3]!, levels[4]!)[0]?.text).toContain("Collected the artwork");
      expect(grouped.steps.at(-1).instruction).toContain("Collected the artwork");
      expect(grouped.tasks[0].acceptedRunId).toBe(grouped.steps[1].id);
      expect(grouped.status).toBe("completed");
      {
        const assistant = await call("bots/create", {
          name: "Archivist",
          description: "",
          title: "",
          notifyOnFinish: false,
          computerMode: "team",
        });
        const sourceTeam = await call("botTeams/create", {
          clientNonce: randomUUID(),
          definition: {
            name: "News",
            members: [lead, { botId: assistant.id, role: "Archive" }],
            peerLinks: [],
          },
        });
        const partner = { name: "Art", members: [writer, designer], peerLinks: [] };
        const art = await call("botTeams/create", {
          clientNonce: randomUUID(),
          definition: partner,
        });
        const collaborate = (version: number) => ({
          id: sourceTeam.id,
          version: 1,
          partners: [{ id: art.id, version }],
          text: "Prepare the cover",
          clientNonce: randomUUID(),
        });
        await call("botTeams/start", collaborate(1), 403);
        await call("botTeams/update", {
          id: art.id,
          version: 1,
          definition: { ...partner, acceptFrom: [sourceTeam.id] },
        });
        await call("botTeams/start", collaborate(1), 403);
        const linked = await inspect((await call("botTeams/start", collaborate(2))).executionId);
        expect(linked.partners).toEqual([
          expect.objectContaining({ name: "Art", leadId: writer!.botId, version: 2 }),
        ]);
        expect(linked.cycleBlocked).toBe(true);
        expect(linked.deliveries).toBe(2);
        expect(linked.status).toBe("completed");
        expect(linked.steps).toHaveLength(5);
        waitOnCover = true;
        const held = await inspect((await call("botTeams/start", collaborate(2))).executionId);
        expect(held.status).toBe("waiting");
        expect(requestGraph(linked)).toHaveLength(3);
        expect(requestGraph(linked, linked.steps[1].id)).toHaveLength(5);
        expect(requestGraph(held)[1]?.step.status).toBe("waiting_input");
        const independent = await inspect(
          (
            await call("botTeams/start", {
              id: art.id,
              version: 2,
              text: "Separate",
              clientNonce: randomUUID(),
            })
          ).executionId,
        );
        expect(independent.status).toBe("waiting");
        await call("botTeams/stop", { id: held.id });
        expect((await inspect(held.id)).status).toBe("cancelled");
        expect((await inspect(independent.id)).status).toBe("waiting");
        await call("botTeams/stop", { id: independent.id });
        waitOnCover = false;
      }
      reporting = false;
      unavailableTool = true;
      const missing = await call("botTeams/start", {
        id,
        version: 2,
        text: "Read a ticket",
        clientNonce: randomUUID(),
      });
      const failed = await inspect(missing.executionId);
      expect(failed.status).toBe("failed");
      expect(failed.steps).toContainEqual(
        expect.objectContaining({ id: failed.tasks[0].attempts[0].runId, status: "failed" }),
      );
      expect(unexpectedCalls).toEqual([]);
      runtime.run = async function* (input, context) {
        const guard = input.guardModelCall!();
        const hold = await guard.beforeCall({
          provider: "fixture",
          modelId: "fixture",
          inputTokensEstimate: 10,
          maxOutputTokens: 20,
          maxCostUsd: 0.1,
        });
        await guard.afterCall(hold, {
          inputTokens: 10,
          outputTokens: 3,
          costUsd: 0.03,
          costSource: "provider-reported",
        });
        yield* scripted(
          { ...input, guardModelCall: undefined, script: [{ assistant: "Ready", complete: true }] },
          context,
        );
      };
      const capped = await call("botTeams/start", {
        id,
        version: 2,
        text: "Small budget",
        clientNonce: randomUUID(),
        budgetCents: 5,
      });
      const limited = await inspect(capped.executionId);
      expect(limited).toMatchObject({
        status: "waiting",
        limitReason: "budget",
        budgetCents: 5,
        usage: { calls: 0 },
      });
      await decide(limited, { action: "budget", budgetCents: 10 });
      const changed = await inspect(capped.executionId);
      expect(changed.pausedAt).toBeTruthy();
      await decide(changed, { action: "resume" });
      const paid = await inspect(capped.executionId);
      expect(paid).toMatchObject({
        status: "completed",
        usage: { calls: 1, tokens: 13, confirmedUsd: 0.03, heldUsd: 0 },
      });
      expect(paid.steps).toHaveLength(1);
      expect(paid.steps[0].id).toBe(capped.runId);
      const editor = lead!.botId;
      const reader = writer!.botId;
      const setAccess = (botId: string, version: number, access: string | null, status = 200) =>
        call("botTeams/changeAccount", { service: "wiki", botId, version, access }, status);
      const audit = (botId: string) => call("botTeams/accountHistory", { botId, service: "wiki" });
      await setAccess(editor, 0, "edit");
      await setAccess(reader, 0, "read");
      const account = (botId: string) =>
        db.botWorkspaceAccount.findFirstOrThrow({ where: { botId, service: "wiki" } });
      const original = await account(editor);
      const readonly = await account(reader);
      expect(original.tokenHash).toBeTruthy();
      expect(original.tokenHash === readonly.tokenHash).toBe(false);
      expect(original.ciphertext === readonly.ciphertext).toBe(false);
      const readTeam = await call("botTeams/create", {
        clientNonce: randomUUID(),
        definition: { ...definition, members: [writer, lead], name: "Readers" },
      });
      const allowedByRun = new Map<string, string[]>();
      const invoke = async (
        team: { id: string; version: number },
        name: string,
        args: Record<string, unknown>,
      ) => {
        runtime.run = async function* (input, context) {
          allowedByRun.set(
            input.runId,
            input.tools.map((t) => t.name),
          );
          yield* scripted(
            {
              ...input,
              script: [{ assistant: "Reference", toolCalls: [{ name, args }], complete: true }],
            },
            context,
          );
        };
        const response = await call("botTeams/start", {
          id: team.id,
          version: team.version,
          clientNonce: randomUUID(),
          text: "Check reference",
        });
        const view = await inspect(response.executionId);
        return { view, names: allowedByRun.get(response.runId), runId: response.runId };
      };
      const pageData = { action: "create", title: "Opening hours", text: "Friday" };
      const assignedTeam = { id, version: 2 };
      const written = await invoke(assignedTeam, "wiki_write", pageData);
      expect(written.names).toContain("wiki_write");
      const pages = await call("botTeams/wikiSearch", { query: "Opening" });
      expect(
        pages.pages,
        JSON.stringify(written.view.steps.map((s: { status: string }) => s.status)),
      ).toMatchObject([{ title: "Opening hours", bot: true }]);
      const pageId = pages.pages[0].pageId;
      const searched = await invoke(readTeam, "wiki_read", { query: "Friday" });
      expect(searched.names).toContain("wiki_read");
      expect(searched.names).not.toContain("wiki_write");
      await invoke(readTeam, "wiki_read", { pageId });
      expect((await audit(reader)).entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ version: 1, action: "search" }),
          expect.objectContaining({ action: "read", target: pageId }),
        ]),
      );
      await invoke(readTeam, "wiki_write", { action: "comment", pageId, text: "not allowed" });
      await invoke(assignedTeam, "wiki_write", {
        action: "comment",
        pageId,
        text: "not allowed",
        botId: reader,
      });
      expect((await call("botTeams/wikiRead", { pageId })).entries).toHaveLength(1);
      await setAccess(editor, 1, "edit");
      await setAccess(editor, 1, null, 409);
      expect((await account(editor)).tokenHash === original.tokenHash).toBe(false);
      await invoke(assignedTeam, "wiki_write", { action: "comment", pageId, text: "Ready" });
      expect((await audit(editor)).entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: "create", version: 1 }),
          expect.objectContaining({ action: "comment", version: 2 }),
        ]),
      );
      await setAccess(editor, 2, null);
      expect(await account(editor)).toMatchObject({
        ciphertext: null,
        tokenHash: null,
        version: 3,
        access: null,
      });
      expect((await invoke(assignedTeam, "wiki_write", pageData)).names).not.toContain(
        "wiki_write",
      );
      const retained = await invoke(readTeam, "wiki_read", { pageId });
      expect((await audit(reader)).entries[0].stepId).toBe(retained.runId);
      const visible = JSON.stringify([
        await call("botTeams/accounts"),
        await audit(editor),
        written.view,
      ]);
      for (const secret of [original.ciphertext, original.tokenHash, readonly.ciphertext])
        expect(visible.includes(secret!)).toBe(false);
    } finally {
      await handles.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
  180_000,
);
