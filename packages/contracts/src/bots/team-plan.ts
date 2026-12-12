import * as z from "zod";
import { hasNoNulByte, Id, IsoDate } from "../ids.js";

export const TEAM_ASSIGNMENT_LIMIT = 20;
export const TEAM_REVISION_LIMIT = 2;
export const TEAM_CALL_LIMIT = 120;
export const TEAM_PROCESSING_MS = 60 * 60 * 1000;
export const TeamBudget = z.number().int().positive().max(100_000_000).nullable();
export const TeamLimitReason = z.enum(["calls", "time", "budget", "pricing"]);
export type TeamLimitReason = z.infer<typeof TeamLimitReason>;
export const TeamUsageSchema = z.object({
  calls: z.number().int(),
  tokens: z.number().int(),
  confirmedUsd: z.number(),
  estimatedUsd: z.number(),
  heldUsd: z.number(),
  missing: z.number().int(),
});
export type TeamUsage = z.infer<typeof TeamUsageSchema>;
const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/);
const instruction = z.string().trim().min(1).max(1600).refine(hasNoNulByte);
const criterion = z.object({
  kind: z.enum(["choice", "result", "approval"]),
  question: z.string().max(300).refine(hasNoNulByte),
  repeatFrom: key.optional(),
  limit: z.number().int().min(2).max(5).optional(),
});
const route = z.object({ key, yes: z.boolean() });
const routing = { criterion: criterion.optional(), when: route.optional() };
const task = z.strictObject({
  key,
  botId: Id,
  purpose: instruction,
  useGoal: z.boolean().optional(),
  deliverable: instruction,
  dependsOn: z.array(key).max(TEAM_ASSIGNMENT_LIMIT).default([]),
  requiredTools: z.array(z.string().min(1).max(120)).max(20).default([]),
});
const draftText = z.string().max(1600).refine(hasNoNulByte);
export const TeamFlowDraft = z.object({
  tasks: z
    .array(
      task.extend({
        purpose: draftText,
        deliverable: draftText,
        ...routing,
        botId: z.union([Id, z.literal("")]),
      }),
    )
    .max(TEAM_ASSIGNMENT_LIMIT),
});
export type TeamFlowDraft = z.infer<typeof TeamFlowDraft>;
export type TeamFlowTask = TeamFlowDraft["tasks"][number];
export const TeamFlowSave = z.object({
  teamId: Id,
  revision: z.number().int().nonnegative(),
  draft: TeamFlowDraft,
  publish: z.boolean(),
});
export type TeamFlowSave = z.infer<typeof TeamFlowSave>;
export const TeamFlowState = z.object({
  revision: z.number().int(),
  draft: TeamFlowDraft.optional(),
  versions: z.array(z.number().int().positive()),
  published: TeamFlowDraft.optional(),
});
export type TeamFlowState = z.infer<typeof TeamFlowState>;
const review = z.strictObject({
  key,
  attempt: z.number().int().min(1).max(TEAM_ASSIGNMENT_LIMIT),
  decision: z.enum(["accept", "revise"]),
  outcome: z.boolean().optional(),
  reason: instruction.optional(),
});

export const TeamPlanChangeSchema = z.strictObject({
  // A lead cannot grant itself permission to omit a result.
  tasks: z
    .array(task.extend({ required: z.literal(true).optional() }))
    .max(TEAM_ASSIGNMENT_LIMIT)
    .default([]),
  reviews: z.array(review).max(TEAM_ASSIGNMENT_LIMIT).default([]),
});
export type TeamPlanChange = z.infer<typeof TeamPlanChangeSchema>;
const operation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("budget"), budgetCents: TeamBudget }),
  z.strictObject({ action: z.literal("stop"), key }),
  z.strictObject({ action: z.literal("skip"), key }),
  z.strictObject({ action: z.literal("accept"), key }),
  z.strictObject({ action: z.literal("yes"), key }),
  z.strictObject({ action: z.literal("no"), key }),
  z.strictObject({ action: z.literal("retry"), key }),
  z.strictObject({ action: z.literal("change"), key, botId: Id, purpose: instruction }),
  z.strictObject({ action: z.literal("confirm") }),
  z.strictObject({ action: z.literal("pause"), key: key.optional() }),
  z.strictObject({ action: z.literal("resume"), key: key.optional() }),
]);
export const TeamDecisionSchema = z.strictObject({
  id: Id,
  revision: z.number().int().nonnegative(),
  clientNonce: Id.max(200),
  operation,
});
export type TeamDecision = z.infer<typeof TeamDecisionSchema>;
export type TeamOperation = TeamDecision["operation"];
const partner = z.object({
  id: Id,
  version: z.number().int().positive(),
  name: z.string(),
  leadId: Id,
  memberIds: z.array(Id),
});
export type TeamPartner = z.infer<typeof partner>;
export const TeamPlanSchema = z.object({
  partners: z.array(partner).max(5).optional(),
  cycleBlocked: z.boolean().optional(),
  decisions: z.array(z.object({ clientNonce: Id, at: IsoDate, operation })).optional(),
  confirmedAt: IsoDate.optional(),
  workflowVersion: z.number().int().positive().optional(),
  goalInput: z.string().optional(),
  sourceExecutionId: Id.optional(),
  closingRunId: Id.optional(),
  decisionRunId: Id.optional(),
  tasks: z
    .array(
      task.extend({
        ...routing,
        choicePending: z.boolean().optional(),
        outcome: z.boolean().optional(),
        pathSkipped: z.boolean().optional(),
        round: z.number().int().positive().optional(),
        exhausted: z.boolean().optional(),
        required: z.boolean().optional(),
        decisionReason: instruction.optional(),
        stopped: z.boolean().optional(),
        paused: z.boolean().optional(),
        pendingReason: instruction.optional(),
        replacementPending: z.boolean().optional(),
        retryOf: Id.optional(),
        attempts: z
          .array(
            z.object({
              runId: Id,
              round: z.number().int().positive().optional(),
              outcome: z.boolean().optional(),
              retryOf: Id.optional(),
              reason: instruction.optional(),
              // Offsets into the delivered instruction, not copies of prior results.
              inputs: z
                .array(
                  z.object({
                    key,
                    start: z.number().int().nonnegative(),
                    end: z.number().int().nonnegative(),
                  }),
                )
                .max(TEAM_ASSIGNMENT_LIMIT)
                .optional(),
            }),
          )
          .max(TEAM_ASSIGNMENT_LIMIT),
        acceptedRunId: Id.optional(),
        skipped: z.boolean().optional(),
      }),
    )
    .max(TEAM_ASSIGNMENT_LIMIT),
  applied: z.array(Id).max(TEAM_ASSIGNMENT_LIMIT * 2),
});
export type TeamPlan = z.infer<typeof TeamPlanSchema>;
export type TeamPlanTask = TeamPlan["tasks"][number];
