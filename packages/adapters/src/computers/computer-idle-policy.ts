import type { ComputerRef, SandboxProvider } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { sandboxKindCapabilities } from "./sandbox/sandbox-kind-capabilities.js";

export const DEFAULT_SANDBOX_IDLE_MS = 10 * 60 * 1000;
/**
 * Default passive uptime cap for providers that bill while running. A viewer alone
 * cannot extend it. Active work and explicit holds have separate deadlines.
 * COMPUTER_MAX_ACTIVE_MS configures the limit; 0 disables it.
 */
export const DEFAULT_COMPUTER_MAX_ACTIVE_MS = 2 * 60 * 60 * 1000;
/**
 * Background shell commands hold a billed computer awake without an active run or user viewer
 * for at most this long. COMPUTER_BACKGROUND_WORK_MAX_ACTIVE_MS configures it; 0 disables it.
 */
const DEFAULT_BACKGROUND_WORK_MAX_ACTIVE_MS = 2 * 60 * 60 * 1000;
export function sandboxIdleMs(): number {
  const raw = Number(process.env.SANDBOX_IDLE_MS ?? DEFAULT_SANDBOX_IDLE_MS);
  return Number.isFinite(raw) && raw >= 30_000 ? raw : DEFAULT_SANDBOX_IDLE_MS;
}

export function computerMaxActiveMs(): number {
  const raw = Number(process.env.COMPUTER_MAX_ACTIVE_MS?.trim() || DEFAULT_COMPUTER_MAX_ACTIVE_MS);
  return Number.isFinite(raw) && (raw === 0 || raw >= 60_000)
    ? raw
    : DEFAULT_COMPUTER_MAX_ACTIVE_MS;
}

function backgroundWorkMaxActiveMs(): number {
  const maxActive = computerMaxActiveMs();
  const configured = process.env.COMPUTER_BACKGROUND_WORK_MAX_ACTIVE_MS?.trim();
  if (maxActive === 0 && !configured) return 0;
  const raw = Number(configured || DEFAULT_BACKGROUND_WORK_MAX_ACTIVE_MS);
  const limit =
    Number.isFinite(raw) && (raw === 0 || raw >= 60_000)
      ? raw
      : DEFAULT_BACKGROUND_WORK_MAX_ACTIVE_MS;
  return limit > 0 && maxActive > 0 ? Math.min(limit, maxActive) : limit;
}

/**
 * After this uptime, passive viewers on self-hosted computers stop postponing idle checks. COMPUTER_MAX_ACTIVE_UNBILLED_MS
 * configures it; unset, 0, or an invalid value leaves it off.
 */
export function unbilledComputerMaxActiveMs(): number {
  const raw = Number(process.env.COMPUTER_MAX_ACTIVE_UNBILLED_MS?.trim() || 0);
  return Number.isFinite(raw) && raw >= 60_000 ? raw : 0;
}

export function activeLimitReached(
  sandbox: SandboxProvider,
  ref: ComputerRef,
  runningSince: Date | null | undefined,
): boolean {
  // Electron owns a native computer's lifetime.
  if (sandboxKindCapabilities(ref.kind).runsOnUserMachine) return false;
  const limit =
    sandbox.billsWhileRunning?.(ref) === true
      ? computerMaxActiveMs()
      : unbilledComputerMaxActiveMs();
  return limit > 0 && runningSince != null && Date.now() - runningSince.getTime() >= limit;
}

type IdleState =
  | { phase: "restricted"; reason: "allowance" | "active_limit" }
  | { phase: "held"; reason: "keep_awake" | "user_input"; until: Date }
  | { phase: "inspect"; until?: Date };

// Only foreground activity moves the background deadline. Probes, checkpoints, passive
// viewers and the heartbeat sent by a hold must never grant another window.
export function idleState(
  sandbox: SandboxProvider,
  ref: ComputerRef,
  computer: { runningSince: Date | null; lastForegroundAt: Date | null; awakeUntil: Date | null },
  allowanceUsed: boolean,
  activeControl: boolean,
): IdleState {
  if (allowanceUsed) return { phase: "restricted", reason: "allowance" };
  const now = Date.now();
  const billed = sandbox.billsWhileRunning?.(ref) === true;
  const capped = activeLimitReached(sandbox, ref, computer.runningSince);

  if (computer.awakeUntil && computer.awakeUntil.getTime() > now)
    return { phase: "held", reason: "keep_awake", until: computer.awakeUntil };
  if (!billed) {
    const until = new Date((computer.lastForegroundAt?.getTime() ?? 0) + sandboxIdleMs());
    if (activeControl || until.getTime() > now)
      return {
        phase: "held",
        reason: "user_input",
        until: activeControl ? new Date(now + sandboxIdleMs()) : until,
      };
    return { phase: "inspect" };
  }
  const last = computer.lastForegroundAt ?? computer.runningSince;
  if (activeControl && last && last.getTime() + sandboxIdleMs() > now)
    return {
      phase: "held",
      reason: "user_input",
      until: new Date(last.getTime() + sandboxIdleMs()),
    };
  const limit = backgroundWorkMaxActiveMs();
  const until = last && limit > 0 ? new Date(last.getTime() + limit) : undefined;
  if (capped && (!until || until.getTime() <= now))
    return { phase: "restricted", reason: "active_limit" };
  return { phase: "inspect", until };
}

export function loadComputer(prisma: Pick<PrismaClient, "computer">, computerId: string) {
  return prisma.computer.findUnique({
    where: { id: computerId },
    select: {
      id: true,
      homeKey: true,
      providerRef: true,
      kind: true,
      ownConnection: true,
      scope: true,
      state: true,
      spaceId: true,
      userId: true,
      memberBotId: true,
      controlHolder: true,
      controlLeaseId: true,
      controlLeaseExpiresAt: true,
      controlBotId: true,
      runningSince: true,
      awakeUntil: true,
      lastForegroundAt: true,
      homeRevisionAt: true,
      homeBackupPendingAt: true,
      homeSaveLimit: true,
      homeRevision: true,
      homeStorageRevision: true,
      restorePending: true,
      updatedAt: true,
    },
  });
}

export function liveComputerExecutionLeases(prisma: PrismaClient, computerId: string, now: Date) {
  return prisma.computerExecutionLease.findMany({
    where: { computerId, expiresAt: { gt: now } },
    select: { runId: true, fence: true },
  });
}

/**
 * A live execution lease means a run is using the computer, except the one a run waiting for
 * takeover keeps for up to a day so no other bot takes its screen. Once the idle check has
 * found that the waiting run no longer holds the computer, that lease must not hold it either.
 * The fence lets a run that resumes in the meantime block the claim again.
 */
export async function noBlockingExecutionLease(
  prisma: PrismaClient,
  computerId: string,
  now: Date,
  protectRecentUse = false,
) {
  const leases = await liveComputerExecutionLeases(prisma, computerId, now);
  const waiting =
    leases.length === 0
      ? []
      : await prisma.run.findMany({
          where: { id: { in: leases.map((lease) => lease.runId) }, status: "waiting_takeover" },
          select: { id: true },
        });
  const heldForTakeover = leases.filter((lease) => waiting.some((run) => run.id === lease.runId));
  return {
    none: {
      // Pausing for input expires the lease immediately. Its update time still marks use.
      // Check in the claim so a release racing the idle job also gets a full idle window.
      ...(protectRecentUse
        ? {
            OR: [
              { expiresAt: { gt: now } },
              { updatedAt: { gt: new Date(now.getTime() - sandboxIdleMs()) } },
            ],
          }
        : { expiresAt: { gt: now } }),
      ...(heldForTakeover.length > 0 ? { NOT: heldForTakeover } : {}),
    },
  };
}

/**
 * Routine-triggered wakes have no human in chat about to send a follow-up, so suspend them
 * shortly after the routine finishes instead of waiting the full interactive idle timeout.
 */
const DEFAULT_ROUTINE_SANDBOX_IDLE_MS = 60 * 1000;

function routineSandboxIdleMs(): number {
  const idle = sandboxIdleMs();
  const raw = Number(process.env.ROUTINE_SANDBOX_IDLE_MS ?? DEFAULT_ROUTINE_SANDBOX_IDLE_MS);
  const routine = Number.isFinite(raw) && raw >= 30_000 ? raw : DEFAULT_ROUTINE_SANDBOX_IDLE_MS;
  return Math.min(routine, idle);
}

export function routineSleepNotAfter(now = Date.now()): Date {
  return new Date(now + routineSandboxIdleMs());
}
