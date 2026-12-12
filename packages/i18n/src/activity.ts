import { i18n } from "@lingui/core";
import { ph, t } from "@lingui/core/macro";
import type {
  RoutineRun,
  RunActivityRow,
  TeamExecution,
  TeamLimitReason,
  TeamOperation,
  TeamPlanTask,
  TeamUsage,
  Ticket,
} from "@rakazo/contracts";
import { TEAM_ASSIGNMENT_LIMIT, TEAM_CALL_LIMIT, TEAM_PROCESSING_MS } from "@rakazo/contracts";
import { formatShortHistoryDate, routineRunLateness } from "@rakazo/core";
import { activityBrowserRouteMessage, activityPreviewText } from "./activity-preview.js";
import { runStatusMessages } from "./run-status.js";

/** "5m ago" for the last week, then a short date in `locale`. */
export function formatRelativeTime(iso: string, locale: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (seconds < 60) return t`just now`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t`${ph({ count: minutes })}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t`${ph({ count: hours })}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return t`${ph({ count: days })}d ago`;
  return formatShortHistoryDate(date, now, locale);
}

/** "Started 2h late" for a scheduled run that started well after its time; else undefined. */
export function routineRunLateLabel(run: RoutineRun): string | undefined {
  const late = routineRunLateness(run);
  if (!late) return undefined;
  if (late.unit === "minutes") return t`Started ${ph({ count: late.count })}m late`;
  if (late.unit === "hours") return t`Started ${ph({ count: late.count })}h late`;
  return t`Started ${ph({ count: late.count })}d late`;
}

export function runStatusLabel(status: RunActivityRow["status"]): string {
  const message = runStatusMessages[status];
  if (!message) return status;
  return i18n.locale ? i18n._(message) : message.message;
}

export function activityBrowserRouteLabel(route: RunActivityRow["browserEgressRoute"]) {
  const message = activityBrowserRouteMessage(route);
  if (!message) return undefined;
  return i18n.locale ? i18n._(message) : message.message;
}

/** What a run is about: its prompt, or who sent the agent message that started it. */
export function activityPreview(run: RunActivityRow): string {
  return activityPreviewText(
    run,
    i18n.locale ? (message, values) => i18n._({ ...message, values }) : undefined,
  );
}

export function teamActionLabel(action: TeamOperation["action"]) {
  switch (action) {
    case "budget":
      return t`Model budget`;
    case "retry":
      return t`Retry task`;
    case "stop":
      return t`Stop task`;
    case "skip":
      return t`Skip task`;
    case "accept":
      return t`Accept result`;
    case "change":
      return t`Edit task`;
    case "pause":
      return t`Pause`;
    case "resume":
      return t`Resume`;
    case "confirm":
      return t`Confirm result`;
  }
}
export function teamTaskLabel(
  task: TeamPlanTask | undefined,
  planned: boolean | undefined,
  status: RunActivityRow["status"],
) {
  if (task?.paused) return status === "running" || status === "leased" ? t`Pausing…` : t`Paused`;
  if (task?.skipped) return t`Skipped`;
  if (task?.stopped) return t`Stopped`;
  if (task?.decisionReason) return t`Needs input`;
  if (planned) return t`Waiting on tasks`;
  return runStatusLabel(status);
}

export function teamHoldLabel(reason: TeamLimitReason) {
  switch (reason) {
    case "budget":
      return t`The next call exceeds the model budget.`;
    case "pricing":
      return t`The next call has no known maximum cost.`;
    case "calls":
      return t`Model call limit reached`;
    case "time":
      return t`Processing time limit reached`;
  }
}
export function teamUsageRows(usage: TeamUsage, locale: string, run?: TeamExecution) {
  const money = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 6,
  });
  const number = new Intl.NumberFormat(locale);
  const rows = [
    {
      label: t`Model calls`,
      value: run ? `${usage.calls} / ${TEAM_CALL_LIMIT}` : String(usage.calls),
    },
    { label: t`Tokens`, value: number.format(usage.tokens) },
  ];
  if (run) {
    const sec = Math.ceil(run.processingMs / 1000);
    rows.push(
      {
        label: t`Processing time`,
        value: `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")} / ${TEAM_PROCESSING_MS / 60000}:00`,
      },
      { label: t`Assignments`, value: `${run.deliveries} / ${TEAM_ASSIGNMENT_LIMIT}` },
    );
  }
  if (usage.calls && (usage.confirmedUsd || (!usage.estimatedUsd && !usage.missing)))
    rows.push({ label: t`Confirmed cost`, value: money.format(usage.confirmedUsd) });
  if (usage.estimatedUsd)
    rows.push({ label: t`Estimated cost`, value: money.format(usage.estimatedUsd) });
  if (usage.heldUsd) rows.push({ label: t`Reserved`, value: money.format(usage.heldUsd) });
  if (usage.missing)
    rows.push({ label: t`Cost unavailable`, value: `${usage.missing} / ${usage.calls}` });
  return rows;
}

export function teamStatusLabel(status: TeamExecution["status"]) {
  switch (status) {
    case "working":
      return t`Running`;
    case "waiting":
      return t`Needs input`;
    case "review":
      return t`Awaiting review`;
    case "stopping":
      return t`Stopping…`;
    default:
      return runStatusLabel(status);
  }
}

export function teamHistoryChoices() {
  return {
    periods: [
      { value: "all", label: t`All time` },
      { value: "7", label: t`Last 7 days` },
      { value: "30", label: t`Last 30 days` },
      { value: "90", label: t`Last 90 days` },
    ],
    statuses: [
      { value: "all", label: t`All statuses` },
      ...(
        ["working", "waiting", "review", "completed", "failed", "stopping", "cancelled"] as const
      ).map((value) => ({ value, label: teamStatusLabel(value) })),
    ],
  };
}
export function teamRoleLabel(role: string | undefined, lead: boolean) {
  if (role === undefined) return "—";
  return lead ? (role ? t`Lead (${role})` : t`Lead`) : role || t`Member`;
}

export function teamChangeLog(run: TeamExecution, botName: (id: string) => string) {
  const rows: {
    at: string;
    title: string;
    detail?: string;
    target?: { botId: string; messageId: string };
  }[] = [];
  for (const step of run.steps) {
    const task = run.tasks.find((task) => task.attempts.some((a) => a.runId === step.id));
    const index = task?.attempts.findIndex((a) => a.runId === step.id);
    const bot = botName(step.botId);
    const title = task && index !== undefined ? `${bot} (${task.key} #${index + 1})` : bot;
    rows.push({ at: step.startedAt ?? step.createdAt, title, detail: step.instruction });
    if (step.completedAt)
      rows.push({
        at: step.completedAt,
        title: `${title} — ${runStatusLabel(step.status)}`,
        detail: step.error ?? step.result,
      });
  }
  for (const { operation, at } of run.decisions ?? []) {
    const action = teamActionLabel(operation.action);
    const title = "key" in operation && operation.key ? `${action} (${operation.key})` : action;
    const detail =
      operation.action === "change"
        ? `${botName(operation.botId)}\n${operation.purpose}`
        : operation.action === "budget"
          ? operation.budgetCents === null
            ? t`No limit`
            : `USD ${(operation.budgetCents / 100).toFixed(2)}`
          : undefined;
    rows.push({ at, title, detail });
  }
  for (const approval of run.approvals) {
    const label =
      approval.state === "answered"
        ? t`Approval answered`
        : approval.state === "expired"
          ? t`Approval expired`
          : t`Approval requested`;
    rows.push({
      at: approval.at,
      title: `${label} (${botName(approval.botId)})`,
      target: { botId: approval.botId, messageId: approval.messageId },
    });
  }
  if (run.stoppedAt) rows.push({ at: run.stoppedAt, title: t`Request stopped` });
  return rows.sort((a, b) => a.at.localeCompare(b.at));
}

export function teamTicketChoices(available: Ticket[] = []) {
  return [
    { value: "none", label: t`No ticket` },
    { value: "new", label: t`New ticket` },
    ...available.map((t) => ({ value: t.id, label: `${t.ref} ${t.title}` })),
  ];
}

export function teamFlowChoices(versions: number[]) {
  return [
    { value: "auto", label: t`Lead decides` },
    ...versions.map((version) => ({ value: String(version), label: t`Workflow v${version}` })),
  ];
}
