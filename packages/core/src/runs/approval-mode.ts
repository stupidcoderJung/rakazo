import { ALLOW_ANY_SITE_ANSWER } from "@rakazo/contracts";
import type { ActionApprovalResolved } from "./action-approval.js";

/**
 * How much a space asks before acting. `never` runs everything without waiting, `auto` lets the approval model pass what
 * fits the owner's request, and `ask` asks before anything that changes something.
 */
export type ApprovalMode = "never" | "auto" | "ask";

const MODE_PERMISSIVENESS: Record<ApprovalMode, number> = {
  ask: 0,
  auto: 1,
  never: 2,
};

/**
 * Effective approval mode for non-direct runs ("When you're away": routines, webhooks, tickets,
 * messages from others). Never looser than the main mode; inherits `mode` when unset.
 */
export function effectiveAwayMode(
  mode: ApprovalMode,
  awayMode: ApprovalMode | null | undefined,
): ApprovalMode {
  if (!awayMode) return mode;
  return MODE_PERMISSIVENESS[awayMode] <= MODE_PERMISSIVENESS[mode] ? awayMode : mode;
}

/** Parse a stored database string into a valid ApprovalMode, or null. */
export function parseStoredApprovalMode(value: string | null | undefined): ApprovalMode | null {
  return value === "never" || value === "auto" || value === "ask" ? value : null;
}

/** Choices shown for the "When you're away" picker; empty in Ask mode (progressive disclosure). */
export function awayModeChoices(
  mode: ApprovalMode,
  checkerAvailable: boolean,
  currentAwayMode?: ApprovalMode | null,
): ApprovalMode[] {
  if (mode === "ask") return [];
  const includeAuto = checkerAvailable || currentAwayMode === "auto" || mode === "auto";
  if (mode === "auto") return includeAuto ? ["auto", "ask"] : ["ask"];
  return ["never", ...(includeAuto ? (["auto"] as const) : []), "ask"];
}

/**
 * Next "When you're away" mode when the user changes their main `Mode` in settings.
 * Switching from Ask or Auto to Never ask keeps the user's stricter away mode so background
 * routines and external triggers don't silently turn off approvals.
 */
export function nextAwayModeForModeChange(
  previousMode: ApprovalMode,
  previousAwayMode: ApprovalMode | null | undefined,
  nextMode: ApprovalMode,
  checkerAvailable: boolean,
): ApprovalMode {
  if (nextMode === "ask") return "ask";
  if (nextMode === "auto") return effectiveAwayMode("auto", previousAwayMode);
  const current = effectiveAwayMode(previousMode, previousAwayMode);
  if (previousMode !== "never" && current !== "never") return current;
  return checkerAvailable ? "auto" : "ask";
}

/** The mode a stored preference means. Skipping approvals is Never ask, an enabled review is Auto. */
export function approvalModeFromPreference(
  preference: {
    enabled: boolean;
    skipApprovals: boolean;
    awayMode?: ApprovalMode | null;
  },
  options?: { direct?: boolean },
): ApprovalMode {
  const directMode: ApprovalMode = preference.skipApprovals
    ? "never"
    : preference.enabled
      ? "auto"
      : "ask";
  if (options?.direct === false) {
    return effectiveAwayMode(directMode, preference.awayMode);
  }
  return directMode;
}

export function approvalPreferenceFromMode(mode: ApprovalMode): {
  enabled: boolean;
  skipApprovals: boolean;
} {
  return { enabled: mode === "auto", skipApprovals: mode === "never" };
}

export type AutoReviewJudgeDecision = "pass" | "ask" | "error";

/**
 * The gate after rule resolution: the approval mode alone decides whether a call asks. A block
 * refuses in every mode. Never ask runs everything else without waiting (the spending limit still
 * applies), except a call `steerable` says outside text could have asked for or a call needing
 * fresh approval after the connection changed. A purchase or an
 * approval a person must give asks in Ask and Auto, and no allow rule or review passes it.
 * Otherwise an ask rule asks, and anything that would ask goes to the approval model in Auto,
 * falling back to asking when no model is set up.
 */
export function planActionGate(input: {
  resolved: ActionApprovalResolved;
  mode: ApprovalMode;
  /** Needs a person whatever the rules say (see toolRequiresExplicitApproval). */
  mandatory?: boolean;
  /** Never ask refuses it: the owner did not start this run, or outside content entered it. */
  steerable?: boolean;
  consequential: boolean;
  /**
   * A call outside content may have steered (a connector read, a memory or skill save, a routine
   * naming a new site or adding a trigger, a settings change, an action on the bot's own
   * computer). Only the approval model checks it.
   */
  reviewOnly?: boolean;
  checkerConfigured: boolean;
  /** A fetch to a site the run was not given (see outboundSiteGate). */
  newDestination?: boolean;
  /** A click that completes a purchase: a person approves it each time in Ask and Auto. */
  purchase?: boolean;
}): "ask" | "allow" | "judge" | "deny" {
  if (input.resolved.decision === "deny") return "deny";
  if (input.mode === "never")
    return input.steerable || input.resolved.source === "stale_connection" ? "deny" : "allow";
  if (input.purchase || input.mandatory) return "ask";
  if (input.resolved.decision === "ask") return "ask";
  const review = input.mode === "auto" && input.checkerConfigured ? "judge" : "ask";
  // A rule for the whole tool is not a choice of sites, so it never allows a new one; only a site
  // rule does, and that makes the site no longer new. The approval model judges a new site on the
  // owner's own words and the full URL: it never sees tool results or inbound messages, so text
  // injected there cannot argue for the site.
  if (input.newDestination) return review;
  if (input.resolved.source === "always_allow") return "allow";
  if (input.consequential) return review;
  return input.reviewOnly && review === "judge" ? "judge" : "allow";
}

/** Map a judge outcome onto ask/allow. Errors fail closed on consequential tools. */
export function applyJudgeDecision(input: {
  decision: AutoReviewJudgeDecision;
  consequential: boolean;
}): "ask" | "allow" {
  if (input.decision === "pass") return "allow";
  if (input.decision === "ask") return "ask";
  return input.consequential ? "ask" : "allow";
}

/**
 * The Markdown characters an approval card title escapes in the names it shows, as a regular
 * expression character class. Web renders the title as Markdown; plain-text surfaces unescape them.
 */
export const CARD_TITLE_ESCAPED_CHARACTERS = "[\\\\`*_[\\]<>~|]";

/**
 * The answers an approval card offers in the menu beside its title rather than as buttons: a
 * routine or email's standing approval, and every site on a fetch.
 */
export function approvalMenuAnswers(block: {
  routineUpdate?: unknown;
  emailEnvelope?: unknown;
  anySite?: boolean;
  actions?: Array<{ id: string }>;
}): string[] {
  if (!block.actions?.some((action) => action.id === "always")) return [];
  return [
    ...(block.routineUpdate || block.emailEnvelope ? ["always"] : []),
    ...(block.anySite ? [ALLOW_ANY_SITE_ANSWER] : []),
  ];
}

export function isApprovalAskBlock(block: {
  kind: string;
  approvalEffectId?: string;
  actions?: Array<{ id: string; label: string }>;
}): boolean {
  if (block.kind !== "ask" || !block.approvalEffectId || !block.actions?.length) return false;
  const actionIds = new Set(block.actions.map((action) => action.id));
  return (
    actionIds.has("allow") &&
    actionIds.has("deny") &&
    [...actionIds].every((id) => id === "allow" || id === "always" || id === "deny")
  );
}

/**
 * A payment receipt's page lines, leaving out any the page named like one of the card's own rows
 * (`labels`, as the app words them), so merchant text never reads as the card's.
 */
export function receiptItems<Item extends { name: string }>(
  items: readonly Item[],
  labels: readonly string[],
): Item[] {
  const own = labels.map((label) => label.trim().toLocaleLowerCase()).filter(Boolean);
  return items.filter((item) => {
    const name = item.name.trim().toLocaleLowerCase();
    // "Total" and "Total due" pose as the card's row; "Totally Oats" doesn't.
    return !own.some(
      (label) => name.startsWith(label) && !/^[\p{L}\p{N}]/u.test(name.slice(label.length)),
    );
  });
}
