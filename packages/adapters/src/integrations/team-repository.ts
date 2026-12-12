import type { RepositoryConnection, RepositoryOperation } from "@rakazo/contracts";
import { RepositoryConnection as connection } from "@rakazo/contracts";
import { z } from "zod";

export const boundRepository = connection.extend({
  subject: z.string(),
  project: z.string(),
  login: z.string(),
});
export type BoundRepository = z.infer<typeof boundRepository>;

export interface RepositoryAdapter {
  verify(
    connection: RepositoryConnection,
    access: "read" | "edit",
    signal: AbortSignal,
  ): Promise<BoundRepository>;
  execute(
    binding: BoundRepository,
    operation: RepositoryOperation,
    signal: AbortSignal,
    check: () => Promise<void>,
  ): Promise<unknown>;
}

export async function repositoryAdapter(allowPrivateEndpoint: boolean): Promise<RepositoryAdapter> {
  const { createRepositoryAdapter } = await import("../providers/repository/gitea.js");
  return createRepositoryAdapter({ allowPrivateEndpoint });
}
