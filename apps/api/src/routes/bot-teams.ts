import {
  changeWorkspaceAccount,
  readWiki,
  searchWiki,
  wikiMember,
  workspaceAccounts,
  workspaceHistory,
  writeWiki,
} from "@rakazo/adapters";
import type {
  Actor,
  ArchiveBotTeamInput,
  BotTeam,
  BotTeamDefinition,
  UpdateBotTeamInput,
} from "@rakazo/contracts";
import { BotTeamDefinitionSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  ensureBoard,
  isSpaceOwner,
  readJsonColumn,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { decideTeamTask } from "../bots/team-decisions.js";
import {
  archiveTeamRequests,
  leadRequests,
  readTeamExecution,
  stopTeamExecution,
  teamActivity,
  teamHistory,
} from "../bots/team-executions.js";
import { saveTeamSchedule, teamSchedules } from "../bots/team-schedules.js";
import { requireTeam } from "../bots/team-start.js";
import { insertTeam, listTemplates, saveTemplate, templateTeam } from "../bots/team-templates.js";
import { saveTeamWorkflow, teamWorkflow } from "../bots/team-workflow.js";
import { sendAsUser } from "../threads/thread-send.js";
import type { RouterContext } from "./context.js";

type TeamRow = Prisma.BotTeamGetPayload<object>;

function teamDto(row: TeamRow, actor: Actor, owner: boolean): BotTeam {
  return {
    id: row.id,
    version: row.version,
    archived: row.archivedAt !== null,
    canEdit: owner || row.createdByUserId === actor.userId,
    definition: readJsonColumn(
      BotTeamDefinitionSchema,
      row.definition,
      { table: "bot_teams", column: "definition", id: row.id },
      "reject",
    ),
  };
}

async function checkRoster(
  tx: Prisma.TransactionClient,
  spaceId: string,
  definition: BotTeamDefinition,
) {
  const ids = definition.members.map((m) => m.botId);
  const allowed = definition.acceptFrom ?? [];
  if (
    allowed.length &&
    (await tx.botTeam.count({ where: { spaceId, id: { in: allowed } } })) !== allowed.length
  )
    throw new ClientError("BAD_REQUEST", "Choose distinct teams from this space.");
  const count = await tx.bot.count({ where: { id: { in: ids }, spaceId, archivedAt: null } });
  if (count !== ids.length)
    throw new ClientError("BAD_REQUEST", "Choose active bots from this space.");
}

export function botTeamsRoutes({ deps, botTeamsEnabled, authed, canUseWorkspace }: RouterContext) {
  const api = botTeamsEnabled.botTeams;
  const db = deps.prisma;
  async function edit(actor: Actor, input: UpdateBotTeamInput | ArchiveBotTeamInput) {
    const { savedTeam, finish } = await withTransactionRetry(() =>
      db.$transaction(async (tx) => {
        const where = { id: input.id, spaceId: actor.spaceId };
        const row = await tx.botTeam.findFirst({ where });
        if (!row) throw new ClientError("NOT_FOUND", "Team not found.");
        const current = teamDto(row, actor, await isSpaceOwner(tx, actor));
        if (!current.canEdit)
          throw new ClientError(
            "FORBIDDEN",
            "Only the team creator or a space owner can change this team.",
          );
        if ("definition" in input || !input.archived) {
          await checkRoster(
            tx,
            actor.spaceId,
            "definition" in input ? input.definition : current.definition,
          );
        }
        const [saved] = await tx.botTeam.updateManyAndReturn({
          where: { ...where, version: input.version },
          data: {
            version: { increment: 1 },
            ...("definition" in input
              ? { definition: input.definition }
              : { archivedAt: input.archived ? new Date() : null }),
          },
        });
        if (!saved)
          throw new ClientError(
            "CONFLICT",
            "This team changed. Reopen it to see the latest version.",
          );
        const finish =
          "archived" in input && input.archived
            ? await archiveTeamRequests(tx, deps, actor, saved.id, input.stopMine)
            : undefined;
        return { savedTeam: teamDto(saved, actor, true), finish };
      }, THREAD_LOCK_TRANSACTION_OPTIONS),
    );
    await finish?.();
    return savedTeam;
  }
  return {
    botTeams: {
      accounts: api.accounts.handler(({ context }) =>
        workspaceAccounts(db, context.actor, deps.secrets),
      ),
      accountHistory: api.accountHistory.handler(({ context, input }) =>
        workspaceHistory(db, context.actor, input),
      ),
      changeAccount: api.changeAccount.handler(({ context, input, signal }) =>
        changeWorkspaceAccount(
          db,
          deps.secrets,
          context.actor,
          input,
          signal ?? new AbortController().signal,
          deps.env.mcpAllowPrivateEndpoint === true,
        ),
      ),
      wikiSearch: api.wikiSearch.handler(({ context, input }) =>
        searchWiki(db, context.actor, input),
      ),
      wikiRead: api.wikiRead.handler(({ context, input }) => readWiki(db, context.actor, input)),
      wikiWrite: api.wikiWrite.handler(({ context: { actor }, input }) =>
        db.$transaction(async (tx) =>
          writeWiki(tx, { ...actor, author: await wikiMember(tx, actor) }, input),
        ),
      ),
      wikiRequests: api.wikiRequests.handler(async ({ context: { actor } }) => {
        await wikiMember(db, actor);
        const rows = await db.botTeamExecution.findMany({
          where: { spaceId: actor.spaceId, userId: actor.userId },
          orderBy: { createdAt: "desc" },
          take: 50,
          select: { id: true, createdAt: true, definition: true },
        });
        return rows.map((row) => ({
          id: row.id,
          team: readJsonColumn(
            BotTeamDefinitionSchema,
            row.definition,
            { table: "bot_team_executions", column: "definition", id: row.id },
            "reject",
          ).name,
          at: row.createdAt.toISOString(),
        }));
      }),
      schedules: api.schedules.handler(({ context, input }) =>
        teamSchedules(db, context.actor, input.teamId),
      ),
      schedule: api.schedule.handler(async ({ context, input }) => {
        await saveTeamSchedule(db, context.actor, input);
        await deps.events.publishSpaceChange?.(context.actor.spaceId, "botTeams");
        await deps.events.publishSpaceChange?.(context.actor.spaceId, "routines");
        return { saved: true };
      }),
      workflow: api.workflow.handler(({ context, input }) =>
        teamWorkflow(db, context.actor, input.teamId, input.version),
      ),
      saveWorkflow: api.saveWorkflow.handler(async ({ context, input }) => {
        const saved = await saveTeamWorkflow(db, context.actor, input);
        await deps.events.publishSpaceChange?.(context.actor.spaceId, "botTeams");
        return saved;
      }),
      decide: authed.botTeams.decide.handler(({ context, input }) =>
        decideTeamTask(deps, context.actor, input),
      ),
      lead: authed.botTeams.lead.handler(async ({ context, input }) => {
        const { actor } = context;
        const enabled = await canUseWorkspace("bot_teams", actor, context.userLabs);
        const requests = await leadRequests(db, actor, input.botId);
        if (!enabled) return { teams: [], requests };
        const rows = await db.botTeam.findMany({
          where: {
            spaceId: actor.spaceId,
            archivedAt: null,
            definition: { path: ["members", "0", "botId"], equals: input.botId },
          },
          orderBy: { updatedAt: "desc" },
        });
        return {
          requests,
          teams: rows.map((row) => ({
            id: row.id,
            name: teamDto(row, actor, false).definition.name,
          })),
        };
      }),
      history: api.history.handler(({ context, input }) => teamHistory(db, context.actor, input)),
      execution: authed.botTeams.execution.handler(({ context, input }) =>
        readTeamExecution(db, context.actor, input.id),
      ),
      stop: authed.botTeams.stop.handler(({ context, input }) =>
        stopTeamExecution(deps, context.actor, input.id),
      ),
      start: api.start.handler(async ({ context, input }) => {
        const { actor } = context;
        const clientNonce = `team:${actor.userId}:${input.id}:${input.clientNonce}`;
        const execution = { teamId: input.id, spaceId: actor.spaceId, userId: actor.userId };
        // A reply lost before a roster change must still resolve to the original lead.
        const prior = await db.botTeamStep.findFirst({
          where: { execution, parentRunId: null, run: { sourceMessage: { clientNonce } } },
          select: {
            id: true,
            executionId: true,
            run: { select: { taskId: true, sourceMessage: { select: { seq: true } } } },
          },
        });
        if (prior?.run.sourceMessage)
          return {
            taskId: prior.run.taskId,
            runId: prior.id,
            seq: prior.run.sourceMessage.seq,
            executionId: prior.executionId,
          };
        const team = await requireTeam(db, actor, input);
        if (input.workflowVersion && input.partners?.length)
          throw new ClientError(
            "BAD_REQUEST",
            "A published workflow already has fixed assignments.",
          );
        if (input.ticket && !(await canUseWorkspace("board", actor, context.userLabs)))
          throw new ClientError("FORBIDDEN", "Board is disabled.");
        const ticket = input.ticket
          ? { ...input.ticket, boardId: (await ensureBoard(db, actor.spaceId)).id }
          : undefined;
        const sent = await sendAsUser(deps, actor, {
          botId: team.members[0]!.botId,
          team: {
            id: input.id,
            version: input.version,
            budgetCents: input.budgetCents,
            sourceExecutionId: input.sourceExecutionId,
            partners: input.partners,
            workflow: input.workflowVersion
              ? { version: input.workflowVersion, goal: input.text }
              : undefined,
            ticket,
          },
          text: input.text,
          artifactIds: input.artifactIds,
          imageHandling: "confirm",
          clientNonce,
        });
        const step = await db.botTeamStep.findFirst({
          where: { execution, id: sent.runId },
          select: { executionId: true },
        });
        if (!step) throw new ClientError("CONFLICT", "This message is not a team request.");
        if (ticket) await deps.events.publishSpaceChange?.(actor.spaceId, "board");
        return { ...sent, executionId: step.executionId };
      }),
      list: api.list.handler(async ({ context: { actor } }) => {
        const [owner, rows, activity] = await Promise.all([
          isSpaceOwner(db, actor),
          db.botTeam.findMany({
            where: { spaceId: actor.spaceId },
            orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          }),
          teamActivity(db, actor),
        ]);
        return rows.map((row) => ({
          ...teamDto(row, actor, owner),
          ...(activity.has(row.id) ? { activity: activity.get(row.id) } : {}),
        }));
      }),
      create: api.create.handler(({ context: { actor }, input }) =>
        db.$transaction(async (tx) => {
          await checkRoster(tx, actor.spaceId, input.definition);
          return teamDto(
            await insertTeam(tx, actor, input.clientNonce, input.definition),
            actor,
            true,
          );
        }),
      ),
      templates: api.templates.handler(({ context }) => listTemplates(db, context.actor)),
      saveTemplate: api.saveTemplate.handler(({ context, input }) =>
        saveTemplate(db, context.actor, input),
      ),
      fromTemplate: api.fromTemplate.handler(({ context: { actor }, input }) =>
        db.$transaction(async (tx) => {
          const { definition, draft } = await templateTeam(tx, actor, input);
          return teamDto(
            await insertTeam(tx, actor, input.clientNonce, definition, draft),
            actor,
            true,
          );
        }),
      ),
      update: api.update.handler(({ context, input }) => edit(context.actor, input)),
      archive: api.archive.handler(({ context, input }) => edit(context.actor, input)),
    },
  };
}
