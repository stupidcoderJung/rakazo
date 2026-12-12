import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id, IsoDate } from "../ids.js";

const service = z.enum(["wiki"]);
export type WorkspaceService = z.infer<typeof service>;
export const WorkspaceAccess = z.enum(["read", "edit"]);
const account = { botId: Id, service };
const version = z.number().int().nonnegative();
export const WorkspaceChange = z.strictObject({
  ...account,
  version,
  access: WorkspaceAccess.nullable(),
});
export type WorkspaceChange = z.infer<typeof WorkspaceChange>;
export const WorkspaceAccount = z.object({
  ...account,
  version,
  access: WorkspaceAccess.nullable(),
  updatedAt: IsoDate,
});
export type WorkspaceAccount = z.infer<typeof WorkspaceAccount>;
export const WorkspaceEvent = z.object({
  id: Id,
  version,
  action: z.string(),
  outcome: z.string(),
  target: z.string().nullable(),
  at: IsoDate,
  executionId: Id.optional(),
  stepId: Id.optional(),
});
export type WorkspaceEvent = z.infer<typeof WorkspaceEvent>;
export const workspaceRpc = {
  accounts: oc.output(z.object({ canManage: z.boolean(), accounts: z.array(WorkspaceAccount) })),
  changeAccount: oc.input(WorkspaceChange).output(z.object({ version })),
  accountHistory: oc
    .input(z.object({ ...account, cursor: Id.optional() }))
    .output(z.object({ entries: z.array(WorkspaceEvent), next: Id.optional() })),
};
