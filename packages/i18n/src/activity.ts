import { i18n } from "@lingui/core";
import { ph, t } from "@lingui/core/macro";
import type {
  ListedBot,
  RoutineRun,
  RunActivityRow,
  TeamExecution,
  TeamFlowTask,
  TeamLimitReason,
  TeamOperation,
  TeamPlanTask,
  TeamRoutine,
  TeamTemplate,
  TeamUsage,
  Ticket,
  WikiWrite,
  WorkspaceAccount,
  WorkspaceEvent,
} from "@rakazo/contracts";
import { TEAM_ASSIGNMENT_LIMIT, TEAM_CALL_LIMIT, TEAM_PROCESSING_MS } from "@rakazo/contracts";
import { formatCron, formatShortHistoryDate, routineRunLateness, templateRole } from "@rakazo/core";
import { activityBrowserRouteMessage, activityPreviewText } from "./activity-preview.js";
import { cronLabels } from "./cron.js";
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
    case "yes":
      return t`Yes`;
    case "no":
      return t`No`;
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
  if (task?.exhausted && !task.acceptedRunId) return t`Repeat limit reached`;
  if (task?.decisionReason || task?.choicePending) return t`Needs input`;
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

export function teamFlowRules(task: TeamFlowTask, tasks: TeamFlowTask[]) {
  const criterion = task.criterion;
  const conditions = [
    { key: "none", label: t`None` },
    { key: "choice", label: t`Ask requester` },
    { key: "approval", label: t`Tool approval` },
    { key: "result", label: t`Review result` },
  ] as const;
  const paths = tasks.flatMap((p, i) => {
    if (!p.criterion || p.criterion.repeatFrom || !task.dependsOn.includes(p.key)) return [];
    return [true, false].map((yes) => ({
      key: `${p.key}.${yes}`,
      label: [i + 1, p.criterion?.question || p.purpose, yes ? t`Yes` : t`No`].join(" · "),
      when: { key: p.key, yes },
    }));
  });
  const ancestors = new Set([task.key]);
  for (let i = 0; i < tasks.length; i++) {
    const count = ancestors.size;
    for (const p of tasks)
      if (ancestors.has(p.key)) for (const key of p.dependsOn) ancestors.add(key);
    if (ancestors.size === count) break;
  }
  return {
    paths: [{ key: "all", label: t`Always` }, ...paths],
    path: task.when ? `${task.when.key}.${task.when.yes}` : "all",
    selectPath: (key: string) => ({ when: paths.find((p) => p.key === key)?.when }),
    conditions: [...conditions],
    setCondition: (key: string) => {
      const kind = conditions.find((item) => item.key === key)?.key;
      return {
        criterion:
          !kind || kind === "none"
            ? undefined
            : { ...criterion, kind, question: criterion?.question ?? "" },
      };
    },
    starts: [
      { key: "-none", label: t`Do not repeat` },
      ...tasks.flatMap((p, i) =>
        ancestors.has(p.key)
          ? [
              {
                key: p.key,
                label: p === task ? t`This task` : [i + 1, p.purpose || t`New task`].join(" "),
              },
            ]
          : [],
      ),
    ],
    setStart: (key: string) => ({
      criterion: criterion && {
        ...criterion,
        repeatFrom: key === "-none" ? undefined : key,
        limit: key === "-none" ? undefined : (criterion.limit ?? 3),
      },
    }),
    limits: [2, 3, 4, 5].map((n) => ({ key: String(n), label: String(n) })),
  };
}
export function teamRoutineLabel(routine: TeamRoutine, teamVersion: number) {
  const link = routine.schedule;
  return [
    ...routine.crons.map((c) => formatCron(c, cronLabels(i18n.locale))),
    routine.watch ? t`Change event` : null,
    routine.timezone,
    !routine.active ? t`Paused` : null,
    link ? t`Workflow v${link.workflowVersion}` : null,
    link && link.teamVersion !== teamVersion ? t`Team changed. Link again to resume.` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function teamFlowChoices(versions: number[]) {
  return [
    { value: "auto", label: t`Lead decides` },
    ...versions.map((version) => ({ value: String(version), label: t`Workflow v${version}` })),
  ];
}

export function teamTemplateLabels(template: TeamTemplate) {
  const role = (i: number) => {
    const number = i + 1;
    return [i === 0 ? t`Lead` : t`Role ${number}`, template.roles[i]?.role]
      .filter(Boolean)
      .join(" · ");
  };
  const roles = template.roles.map(({ manager }, i) => ({
    label: role(i),
    manager: manager === undefined ? "" : role(manager),
  }));
  const peers = template.peers.map(([a, b]) => [role(a), role(b)].join(" ↔ "));
  const tasks = template.flow.tasks;
  const index = (key: string) => tasks.findIndex((t) => t.key === key) + 1;
  const steps = tasks.map((task, i) => {
    const who = role(templateRole(template, task.botId));
    const rules = teamFlowRules(task, tasks);
    const from = task.criterion?.repeatFrom;
    const detail = [
      task.dependsOn.length ? `${task.dependsOn.map(index).join(", ")} → ${i + 1}` : "",
      task.when ? `${index(task.when.key)} · ${task.when.yes ? t`Yes` : t`No`}` : "",
      rules.conditions.find((c) => c.key === task.criterion?.kind)?.label,
      from ? `↻ ${index(from)}–${i + 1} × ${task.criterion?.limit}` : "",
      ...task.requiredTools,
    ]
      .filter(Boolean)
      .join(" · ");
    return { key: task.key, label: `${i + 1}. ${who}`, detail };
  });
  return { roles, peers, steps };
}

export function wikiByline(item: {
  version: number | null;
  author: string;
  bot: boolean;
  at: string;
  restoredFrom?: number | null;
}) {
  const { author, restoredFrom } = item;
  return [
    item.version ? `v${item.version}` : "",
    restoredFrom ? t`Restored from v${restoredFrom}` : "",
    item.bot ? t`${author} (bot)` : author,
    new Date(item.at).toLocaleString(),
  ]
    .filter(Boolean)
    .join(" · ");
}
export function wikiEditLabel(draft?: WikiWrite) {
  switch (draft?.action) {
    case "create":
      return t`New page`;
    case "edit":
      return t`Edit page`;
    case "restore":
      return t`Restore v${draft.from}?`;
    case "comment":
      return t`Add comment`;
    default:
      return t`Wiki`;
  }
}
export function wikiLinkOptions(items: { id: string; team: string; at: string }[] = []) {
  return [
    { value: "none", label: t`No request` },
    ...items.map((item) => ({
      value: item.id,
      label: [item.team, new Date(item.at).toLocaleString()].join(" · "),
    })),
  ];
}

export function workspaceBotOptions(bots: ListedBot[], accounts: WorkspaceAccount[]) {
  const available = bots.map((b) => ({ value: b.id, label: b.name, active: true }));
  const ids = new Set(
    [...accounts.map((a) => a.botId)].filter((id) => !bots.some((b) => b.id === id)),
  );
  return [
    ...available,
    ...Array.from(ids, (value, i) => {
      const number = i + 1;
      return { value, label: t`Unavailable bot ${number}`, active: false };
    }),
  ];
}
export function workspaceServiceChoices() {
  return [
    { value: "wiki", label: t`Wiki` },
    { value: "repository", label: t`Repository` },
  ];
}
export function accessChoices() {
  return [
    { value: "read", label: t`Read only` },
    { value: "edit", label: t`Read and edit` },
  ] as const;
}
export function workspaceEventLabel(entry: WorkspaceEvent) {
  const actions: Record<string, string> = {
    connect: t`Connected`,
    rotate: t`Token replaced`,
    disconnect: t`Disconnected`,
    search: t`Searched wiki`,
    read: t`Read page`,
    create: t`Created page`,
    edit: t`Edited page`,
    comment: t`Commented`,
    restore: t`Restored page`,
    issues: t`Listed issues`,
    issue: t`Read issue`,
    comments: t`Read comments`,
    pages: t`Listed remote pages`,
    page: t`Read remote page`,
    open: t`Opened issue`,
    reply: t`Replied`,
    publish: t`Published remote page`,
  };
  const accountAction = ["connect", "rotate", "disconnect"].includes(entry.action);
  const resource = [
    "issue",
    "comments",
    "page",
    "open",
    "reply",
    "publish",
    "issues",
    "pages",
  ].includes(entry.action);
  const access = accountAction ? accessChoices().find((o) => o.value === entry.target) : undefined;
  const status =
    entry.outcome === "done" ? "" : entry.outcome === "failed" ? t`Failed` : t`Unconfirmed`;
  return {
    title: [actions[entry.action], access?.label, resource ? entry.target : "", status]
      .filter(Boolean)
      .join(" · "),
    detail: [`v${entry.version}`, new Date(entry.at).toLocaleString()].join(" · "),
  };
}
