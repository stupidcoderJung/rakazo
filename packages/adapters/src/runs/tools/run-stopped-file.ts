import type { ComputerFileEntry } from "@rakazo/adapter-kit";
import { SandboxFileTooLargeError } from "@rakazo/adapter-kit";
import { computerServesBot } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { sandboxKindCapabilities } from "../../computers/sandbox/sandbox-kind-capabilities.js";
import {
  normalizeWorkspacePath,
  teamBotWorkspaceDirectory,
  toComputerRef,
} from "../../computers/screens/computer-support.js";
import type { RunContext } from "../assembly/run-context.js";

async function loadStoppedComputerForRead(ctx: RunContext, canReadProviderSnapshot: boolean) {
  const { bot, computer, deps, run } = ctx;
  const stored = computer.stored;
  if (computer.lazy.ready || computer.kind !== stored.kind || !canReadProviderSnapshot)
    return undefined;

  const where = {
    id: stored.id,
    spaceId: run.spaceId,
    scope: stored.scope,
    kind: stored.kind,
    state: "suspended",
    providerRef: { not: null },
    restorePending: false,
    maintenanceId: null,
    controlLeaseId: null,
    AND: [computerServesBot(bot.id)],
  };
  const suspended = await deps.prisma.computer.findFirst({
    where,
    select: {
      homeKey: true,
      kind: true,
      providerRef: true,
      screenGeneration: true,
      homeRevision: true,
      homeRevisionAt: true,
    },
  });
  if (!suspended?.providerRef) return undefined;

  const unchanged = async () =>
    Boolean(
      await deps.prisma.computer.findFirst({
        where: {
          ...where,
          providerRef: suspended.providerRef,
          screenGeneration: suspended.screenGeneration,
          homeRevision: suspended.homeRevision,
          homeRevisionAt: suspended.homeRevisionAt,
        },
        select: { id: true },
      }),
    );

  return { stored, suspended, unchanged };
}

export async function readStoppedRunFile(ctx: RunContext, storedPath: string, maxBytes: number) {
  const { bot, computer, context, deps } = ctx;
  const path = normalizeWorkspacePath(storedPath);
  // Normal startup materializes attachments and removes deleted bots' folders. The provider's
  // snapshot predates that work, so use only ordinary files in this bot's home or shared files.
  if (
    !path ||
    path.split("/").includes("attachments") ||
    (computer.mode === "team" &&
      !path.startsWith(`${teamBotWorkspaceDirectory(bot.id)}/`) &&
      !path.startsWith("shared/"))
  )
    return undefined;

  const canReadProviderSnapshot = Boolean(
    sandboxKindCapabilities(computer.stored.kind).readStoppedFiles && deps.sandbox.readStoppedFile,
  );
  const resolved = await loadStoppedComputerForRead(ctx, canReadProviderSnapshot);
  if (!resolved) return undefined;
  const { stored, suspended, unchanged } = resolved;

  const result = await getLogger().withContext({ "computer.id": stored.id }, () =>
    bestEffort(
      "read stopped computer file",
      deps.sandbox
        .readStoppedFile?.(toComputerRef(suspended), path, context, {
          maxBytes,
          savedAt:
            suspended.homeRevision === "empty"
              ? undefined
              : (suspended.homeRevisionAt ?? undefined),
        })
        .catch((error: unknown) => {
          if (error instanceof SandboxFileTooLargeError) return error;
          throw error;
        }),
    ),
  );
  context.signal.throwIfAborted();
  if (!result) return undefined;

  // Discard a snapshot read if another caller woke, reset, migrated, or moved the computer.
  if (!(await unchanged())) return undefined;
  if (result instanceof SandboxFileTooLargeError) throw result;
  getLogger().info("computer.file_read_without_wake", { "computer.id": stored.id });
  return result;
}

export async function listStoppedRunFiles(
  ctx: RunContext,
  storedDirPath: string,
): Promise<ComputerFileEntry[] | undefined> {
  const { bot, computer, context, deps } = ctx;
  const path = normalizeWorkspacePath(storedDirPath);
  const botDir = teamBotWorkspaceDirectory(bot.id);
  if (
    path.split("/").includes("attachments") ||
    (computer.mode === "team" &&
      path !== botDir &&
      !path.startsWith(`${botDir}/`) &&
      path !== "shared" &&
      !path.startsWith("shared/"))
  )
    return undefined;

  const canReadProviderSnapshot = Boolean(
    sandboxKindCapabilities(computer.stored.kind).readStoppedFiles && deps.sandbox.listStoppedFiles,
  );
  const resolved = await loadStoppedComputerForRead(ctx, canReadProviderSnapshot);
  if (!resolved) return undefined;
  const { stored, suspended, unchanged } = resolved;

  const result = await getLogger().withContext({ "computer.id": stored.id }, () =>
    bestEffort(
      "list stopped computer files",
      deps.sandbox.listStoppedFiles?.(toComputerRef(suspended), path, context, {
        savedAt:
          suspended.homeRevision === "empty" ? undefined : (suspended.homeRevisionAt ?? undefined),
      }),
    ),
  );
  context.signal.throwIfAborted();
  if (!result) return undefined;

  if (!(await unchanged())) return undefined;
  getLogger().info("computer.file_list_without_wake", { "computer.id": stored.id });
  return result;
}
