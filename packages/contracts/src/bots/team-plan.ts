import * as z from "zod";
import { hasNoNulByte, Id, IsoDate } from "../ids.js";

export const TEAM_ASSIGNMENT_LIMIT = 20;
export const TEAM_REVISION_LIMIT = 2;
const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/);
const instruction = z.string().trim().min(1).max(1600).refine(hasNoNulByte);
const task = z.strictObject({
  key,
  botId: Id,
  purpose: instruction,
  deliverable: instruction,
  dependsOn: z.array(key).max(TEAM_ASSIGNMENT_LIMIT).default([]),
  requiredTools: z.array(z.string().min(1).max(120)).max(20).default([]),
});
const review = z.strictObject({
  key,
  attempt: z.number().int().min(1).max(TEAM_ASSIGNMENT_LIMIT),
  decision: z.enum(["accept", "revise"]),
  reason: instruction.optional(),
});

export const TeamPlanChangeSchema = z.strictObject({
  tasks: z.array(task).max(TEAM_ASSIGNMENT_LIMIT).default([]),
  reviews: z.array(review).max(TEAM_ASSIGNMENT_LIMIT).default([]),
});
export type TeamPlanChange = z.infer<typeof TeamPlanChangeSchema>;
const operation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("stop"), key }),
  z.strictObject({ action: z.literal("skip"), key }),
  z.strictObject({ action: z.literal("accept"), key }),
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
export const TeamPlanSchema = z.object({
  decisions: z.array(z.object({ clientNonce: Id, at: IsoDate, operation })).optional(),
  confirmedAt: IsoDate.optional(),
  closingRunId: Id.optional(),
  decisionRunId: Id.optional(),
  tasks: z
    .array(
      task.extend({
        decisionReason: instruction.optional(),
        stopped: z.boolean().optional(),
        paused: z.boolean().optional(),
        pendingReason: instruction.optional(),
        replacementPending: z.boolean().optional(),
        attempts: z
          .array(z.object({ runId: Id, reason: instruction.optional() }))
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
