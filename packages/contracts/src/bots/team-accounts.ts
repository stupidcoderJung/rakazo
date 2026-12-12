import { oc } from "@orpc/contract";
import * as z from "zod";
import { hasNoNulByte, Id, IsoDate } from "../ids.js";

const part = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/);
export const RepositoryConnection = z.strictObject({
  server: z.string().trim().max(400).url(),
  owner: part,
  repository: part,
  token: z
    .string()
    .trim()
    .min(16)
    .max(512)
    .regex(/^[a-zA-Z0-9._~-]+$/),
});
export type RepositoryConnection = z.infer<typeof RepositoryConnection>;
const at = { accountVersion: z.number().int().positive() };
const issue = z.number().int().positive();
const title = z.string().trim().min(1).max(160).refine(hasNoNulByte);
const pageName = title.refine((v) => !/[\\/?#%\p{Cc}]/u.test(v) && v !== "." && v !== "..");
export const REPOSITORY_TEXT_LIMIT = 16000;
const text = z.string().trim().min(1).max(REPOSITORY_TEXT_LIMIT).refine(hasNoNulByte);
const page = z.number().int().positive().max(10000).optional();
export const RepositoryRead = z.discriminatedUnion("action", [
  z.strictObject({ ...at, action: z.literal("issues"), page }),
  z.strictObject({ ...at, action: z.literal("issue"), issue }),
  z.strictObject({ ...at, action: z.literal("comments"), issue, page }),
  z.strictObject({ ...at, action: z.literal("pages"), page }),
  z.strictObject({ ...at, action: z.literal("page"), name: pageName }),
]);
export const RepositoryWrite = z.discriminatedUnion("action", [
  z.strictObject({ ...at, action: z.literal("open"), title, text }),
  z.strictObject({ ...at, action: z.literal("reply"), issue, text }),
  z.strictObject({ ...at, action: z.literal("publish"), name: pageName, text }),
]);
export type RepositoryOperation = z.infer<typeof RepositoryRead> | z.infer<typeof RepositoryWrite>;

const service = z.enum(["wiki", "repository"]);
export type WorkspaceService = z.infer<typeof service>;
export const WorkspaceAccess = z.enum(["read", "edit"]);
const account = { botId: Id, service };
const version = z.number().int().nonnegative();
export const WorkspaceChange = z
  .strictObject({
    ...account,
    version,
    access: WorkspaceAccess.nullable(),
    connection: RepositoryConnection.optional(),
  })
  .refine((input) => (input.service === "repository" && !!input.access) === !!input.connection);
export type WorkspaceChange = z.infer<typeof WorkspaceChange>;
export const WorkspaceAccount = z.object({
  ...account,
  version,
  access: WorkspaceAccess.nullable(),
  updatedAt: IsoDate,
  destination: RepositoryConnection.omit({ token: true }).extend({ login: z.string() }).optional(),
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
