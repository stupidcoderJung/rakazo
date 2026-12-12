import { oc } from "@orpc/contract";
import * as z from "zod";
import { CreateTicketInput } from "../artifacts/board.js";
import { hasNoNulByte, Id, IsoDate, NO_NUL_MESSAGE, RunStatus } from "../ids.js";
import { ATTACHMENT_COUNT_CEILING } from "../threads/attachments.js";
import { BotMessageIntent } from "../threads/message-blocks.js";
import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "../threads/thread.js";
import { threadSendOutput } from "../threads/thread-send.js";
import { workspaceRpc } from "./team-accounts.js";
import {
  TeamBudget,
  TeamDecisionSchema,
  TeamFlowDraft,
  TeamFlowSave,
  TeamFlowState,
  TeamLimitReason,
  TeamPlanSchema,
  TeamUsageSchema,
} from "./team-plan.js";
import { wikiRpc } from "./wiki.js";

export const TEAM_NAME_LIMIT = 100;
export const TEAM_ROLE_LIMIT = 300;
const member = z.object({
  managerId: Id.optional(),
  botId: Id,
  role: z.string().trim().max(TEAM_ROLE_LIMIT).refine(hasNoNulByte, NO_NUL_MESSAGE),
});

/** The first member leads. The team can change roles without editing bot instructions. */
export const BotTeamDefinitionSchema = z
  .object({
    name: z.string().trim().min(1).max(TEAM_NAME_LIMIT).refine(hasNoNulByte, NO_NUL_MESSAGE),
    members: z.array(member).min(2).max(100),
    acceptFrom: z.array(Id).max(100).optional(),
    peerLinks: z.array(z.tuple([Id, Id])).max(4950),
  })
  .superRefine(({ members, peerLinks }, ctx) => {
    const ids = new Set(members.map((m) => m.botId));
    if (ids.size !== members.length)
      ctx.addIssue({ code: "custom", path: ["members"], message: "Choose each bot only once." });
    for (const [i, member] of members.entries()) {
      if (!member.managerId) continue;
      const seen = new Set([member.botId]);
      let parent: string | undefined = member.managerId;
      while (parent) {
        const manager = members.find((m) => m.botId === parent);
        if (!i || !manager || seen.has(parent) || manager === members[0] || !manager.role) {
          ctx.addIssue({
            code: "custom",
            path: ["members", i, "managerId"],
            message: "Choose a sublead with a role outside this chain.",
          });
          return;
        }
        seen.add(parent);
        parent = manager.managerId;
      }
    }
    ids.delete(members[0]?.botId ?? "");
    const seen = new Set<string>();
    for (const [a, b] of peerLinks) {
      const key = JSON.stringify([a, b].sort());
      if (!ids.has(a) || !ids.has(b) || a === b || seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["peerLinks"],
          message: "Choose a unique pair of teammates.",
        });
        return;
      }
      seen.add(key);
    }
  });
export type BotTeamDefinition = z.infer<typeof BotTeamDefinitionSchema>;
const revision = z.object({ id: Id, version: z.number().int().positive() });
const BotTeamSchema = revision.extend({
  definition: BotTeamDefinitionSchema,
  archived: z.boolean(),
  canEdit: z.boolean(),
  activity: z.enum(["waiting", "working"]).optional(),
});
export type BotTeam = z.infer<typeof BotTeamSchema>;
const CreateBotTeamInput = z.object({
  clientNonce: z.string().min(1).max(200).refine(hasNoNulByte, NO_NUL_MESSAGE),
  definition: BotTeamDefinitionSchema,
});
export const UpdateBotTeamInput = revision.extend({ definition: BotTeamDefinitionSchema });
export const ArchiveBotTeamInput = revision.extend({
  archived: z.boolean(),
  stopMine: z.boolean().optional(),
});

export type UpdateBotTeamInput = z.infer<typeof UpdateBotTeamInput>;
export type ArchiveBotTeamInput = z.infer<typeof ArchiveBotTeamInput>;

const teamStep = z.object({
  id: Id,
  botId: Id,
  parentRunId: Id.nullable(),
  status: RunStatus,
  intent: BotMessageIntent.optional(),
  senderId: Id.optional(),
  receivedAt: IsoDate.optional(),
  receivedFiles: z.array(z.object({ id: Id, name: z.string() })).optional(),
  instruction: z.string(),
  result: z.string(),
  actionMessageId: Id.optional(),
  paused: z.boolean().optional(),
  needsApproval: z.boolean().optional(),
  outcomeUnknown: z.boolean().optional(),
  completedEffects: z.number().int().optional(),
  usage: TeamUsageSchema.optional(),
  error: z.string().nullable().optional(),
  timeline: z
    .array(z.object({ status: RunStatus.nullable(), start: IsoDate, end: IsoDate.nullable() }))
    .optional(),
  files: z.array(z.object({ id: Id, name: z.string() })).optional(),
  createdAt: IsoDate,
  startedAt: IsoDate.nullable(),
  completedAt: IsoDate.nullable(),
  attempts: z.number().int(),
  replyToMessageId: Id.nullable(),
  sourceMessageId: Id.nullable(),
});
const summary = z.object({
  id: Id,
  teamId: Id,
  version: z.number().int(),
  createdAt: IsoDate,
  goal: z.string(),
  status: z.enum(["working", "waiting", "review", "failed", "stopping", "cancelled", "completed"]),
});
export const TeamHistoryInput = z.object({
  teamId: Id,
  before: Id.optional(),
  days: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional(),
  status: summary.shape.status.optional(),
});
export type TeamHistoryInput = z.infer<typeof TeamHistoryInput>;
const execution = summary.extend({
  partners: TeamPlanSchema.shape.partners,
  cycleBlocked: TeamPlanSchema.shape.cycleBlocked,
  sourceExecutionId: Id.optional(),
  stoppedAt: IsoDate.optional(),
  attachments: z.array(z.object({ id: Id, name: z.string(), available: z.boolean() })),
  approvals: z.array(
    z.object({
      messageId: Id,
      botId: Id,
      at: IsoDate,
      state: z.enum(["pending", "answered", "expired"]),
    }),
  ),
  steps: z.array(teamStep),
  budgetCents: TeamBudget,
  limitReason: TeamLimitReason.optional(),
  usage: TeamUsageSchema,
  processingMs: z.number(),
  deliveries: z.number().int(),
  tasks: TeamPlanSchema.shape.tasks,
  canStop: z.boolean(),
  leadUnavailable: z.boolean().optional(),
  revision: z.number().int(),
  roster: BotTeamDefinitionSchema,
  decisions: TeamPlanSchema.shape.decisions,
  confirmedAt: IsoDate.optional(),
  workflowVersion: z.number().int().positive().optional(),
  pausedAt: IsoDate.optional(),
});
export type TeamExecution = z.infer<typeof execution>;
export type TeamStep = z.infer<typeof teamStep>;
const leadMenu = z.object({
  teams: z.array(z.object({ id: Id, name: z.string() })),
  requests: z.array(z.object({ id: Id, goal: z.string() })),
});
export type TeamLeadMenu = z.infer<typeof leadMenu>;
export const TeamTicketInput = z.union([
  z.strictObject({ title: CreateTicketInput.shape.title }),
  z.strictObject({ id: Id }),
]);
export type TeamTicketInput = z.infer<typeof TeamTicketInput>;
export const TeamSchedule = z.strictObject({
  teamId: Id,
  teamVersion: z.number().int().positive(),
  workflowVersion: z.number().int().positive(),
  parallel: z.boolean().default(false),
});
export type TeamSchedule = z.infer<typeof TeamSchedule>;
export const TeamScheduleEdit = z.strictObject({
  routineId: Id,
  updatedAt: IsoDate,
  schedule: TeamSchedule.nullable(),
});
export type TeamScheduleEdit = z.infer<typeof TeamScheduleEdit>;
const teamRoutine = z.object({
  id: Id,
  name: z.string(),
  timezone: z.string(),
  crons: z.array(z.string()),
  active: z.boolean(),
  watch: z.boolean(),
  updatedAt: IsoDate,
  schedule: TeamSchedule.nullable(),
});
export type TeamRoutine = z.infer<typeof teamRoutine>;
const index = z.number().int().min(0).max(99);
export const TeamTemplate = z.object({
  roles: z
    .array(z.object({ role: member.shape.role, manager: index.optional() }))
    .min(2)
    .max(100),
  peers: z.array(z.tuple([index, index])).max(4950),
  flow: TeamFlowDraft,
});
export type TeamTemplate = z.infer<typeof TeamTemplate>;
const storedTemplate = z.object({
  name: BotTeamDefinitionSchema.shape.name,
  template: TeamTemplate,
});
export const TemplateRecord = storedTemplate.extend({ id: Id });
export type TemplateRecord = z.infer<typeof TemplateRecord>;
export const SaveTemplate = revision.extend({
  name: storedTemplate.shape.name,
  clientNonce: CreateBotTeamInput.shape.clientNonce,
  workflowVersion: z.number().int().positive().optional(),
});
export type SaveTemplate = z.infer<typeof SaveTemplate>;
export const UseTemplate = z.object({
  templateId: Id,
  name: storedTemplate.shape.name,
  clientNonce: CreateBotTeamInput.shape.clientNonce,
  botIds: z.array(Id).min(2).max(100),
});
export type UseTemplate = z.infer<typeof UseTemplate>;
export const botTeamsRpc = {
  ...workspaceRpc,
  ...wikiRpc,
  templates: oc.output(z.array(TemplateRecord)),
  saveTemplate: oc.input(SaveTemplate).output(TemplateRecord),
  fromTemplate: oc.input(UseTemplate).output(BotTeamSchema),
  schedules: oc.input(z.object({ teamId: Id })).output(z.array(teamRoutine)),
  schedule: oc.input(TeamScheduleEdit).output(z.object({ saved: z.boolean() })),
  decide: oc.input(TeamDecisionSchema).output(z.object({ revision: z.number().int() })),
  workflow: oc
    .input(z.object({ teamId: Id, version: z.number().int().positive().optional() }))
    .output(TeamFlowState),
  saveWorkflow: oc
    .input(TeamFlowSave)
    .output(z.object({ revision: z.number().int(), version: z.number().int().optional() })),
  lead: oc.input(z.object({ botId: Id })).output(leadMenu),
  history: oc.input(TeamHistoryInput).output(z.array(summary)),
  execution: oc.input(z.object({ id: Id })).output(execution),
  stop: oc.input(z.object({ id: Id })).output(z.object({ stopped: z.boolean() })),
  start: oc
    .input(
      revision.extend({
        text: z
          .string()
          .trim()
          .min(1)
          .max(THREAD_MESSAGE_TEXT_MAX_LENGTH)
          .refine(hasNoNulByte, NO_NUL_MESSAGE),
        clientNonce: CreateBotTeamInput.shape.clientNonce,
        artifactIds: z.array(Id).max(ATTACHMENT_COUNT_CEILING).optional(),
        budgetCents: TeamBudget.optional(),
        sourceExecutionId: Id.optional(),
        ticket: TeamTicketInput.optional(),
        workflowVersion: z.number().int().positive().optional(),
        partners: z.array(revision).max(5).optional(),
      }),
    )
    .output(threadSendOutput.extend({ executionId: Id })),
  list: oc.output(z.array(BotTeamSchema)),
  create: oc.input(CreateBotTeamInput).output(BotTeamSchema),
  update: oc.input(UpdateBotTeamInput).output(BotTeamSchema),
  archive: oc.input(ArchiveBotTeamInput).output(BotTeamSchema),
};
