import { useLingui } from "@lingui/react/macro";
import type {
  BotTeam,
  ListedBot,
  TeamExecution,
  TeamFlowDraft,
  TeamFlowState,
  TeamFlowTask,
} from "@rakazo/contracts";
import { TEAM_ASSIGNMENT_LIMIT } from "@rakazo/contracts";
import {
  addFlowTask,
  checkTeamFlow,
  directReports,
  flowDependencies,
  flowStructure,
  removeFlowTask,
  updateFlowTask,
} from "@rakazo/core";
import { teamFlowChoices, teamFlowRules } from "@rakazo/i18n/activity";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure,
  Input,
  Label,
  OptionSelect,
  SectionHeading,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

import { TeamSchedules } from "./TeamSchedules";

type Props = {
  team: BotTeam;
  bots: ListedBot[];
  disabled: boolean;
  version?: number;
  change: (version?: number) => void;
};
export function WorkflowPicker(props: Props) {
  const { team, version, disabled, change } = props;
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const flow = useQuery(
    queries.botTeams.workflow.queryOptions({ input: { teamId: team.id, version } }),
  );
  const [editing, setEditing] = useState(false);
  if (flow.error) return <Notice tone="error">{errorText(flow.error)}</Notice>;
  if (!flow.data) return null;
  const choices = teamFlowChoices(flow.data.versions);
  return (
    <>
      {choices.length > 1 || version ? (
        <div className="flex flex-wrap items-center gap-2">
          <OptionSelect
            className="w-auto"
            aria-label={t`Workflow`}
            disabled={disabled}
            value={version?.toString() ?? "auto"}
            options={choices}
            onValueChange={(value) => change(value === "auto" ? undefined : Number(value))}
          />
          {team.canEdit ? (
            <Button
              variant="ghost"
              type="button"
              disabled={disabled}
              onClick={() => setEditing(true)}
            >{t`Edit workflow`}</Button>
          ) : null}
        </div>
      ) : team.canEdit ? (
        <Button
          className="h-auto w-fit p-0 text-muted-foreground"
          variant="link"
          type="button"
          disabled={disabled}
          onClick={() => setEditing(true)}
        >
          <Plus />
          {t`Workflow`}
        </Button>
      ) : null}
      {version && flow.data.published ? (
        <Disclosure summary={t`Tasks`} summaryClassName="text-body-sm text-muted-foreground">
          {flow.data.published.tasks.map((task) => (
            <div key={task.key} className="mt-1 grid gap-1 text-body-sm">
              <span>{task.purpose}</span>
              <span className="text-muted-foreground">
                {props.bots.find((b) => b.id === task.botId)?.name ?? t`Unavailable`}
                {task.useGoal ? <span className="ms-2">{t`Includes request text`}</span> : null}
              </span>
            </div>
          ))}
        </Disclosure>
      ) : null}
      {version ? <TeamSchedules team={team} version={version} disabled={disabled} /> : null}
      {editing ? <Editor {...props} state={flow.data} close={() => setEditing(false)} /> : null}
    </>
  );
}

function Editor({
  team,
  bots,
  disabled,
  state,
  change,
  close,
}: Props & { state: TeamFlowState; close: () => void }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [revision] = useState(state.revision);
  const [draft, setDraft] = useState<TeamFlowDraft>(state.draft ?? { tasks: [] });
  const [selected, select] = useState(draft.tasks[0]?.key ?? "");
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const history = useQuery({
    ...queries.botTeams.history.queryOptions({ input: { teamId: team.id, status: "completed" } }),
    enabled: importing,
  });
  const task = draft.tasks.find((t) => t.key === selected) ?? draft.tasks[0];
  const save = useSave<boolean, { revision: number; version?: number }>({
    save: (publish, rpc) =>
      rpc.botTeams.saveWorkflow({ teamId: team.id, draft, revision, publish }),
    onSaved: ({ version }) => {
      if (version) change(version);
      close();
    },
    stale: [queries.botTeams.workflow.key()],
    onFailed: (e) => setError(errorText(e, t`Could not save workflow`)),
  });
  const load = useSave<string, TeamExecution>({
    save: (id, rpc) => rpc.botTeams.execution({ id }),
    onSaved: (run) => {
      if (!run.tasks.length || run.status !== "completed") {
        setError(t`No completed tasks`);
        return;
      }
      const structure = flowStructure(run.tasks, team.definition);
      setDraft(structure);
      select(structure.tasks[0]!.key);
      setImporting(false);
      setError("");
    },
    onFailed: (e) => setError(errorText(e, t`Could not load tasks`)),
  });
  const busy = disabled || save.pending || load.pending;
  const workers = directReports(team.definition).flatMap((m) => {
    const bot = bots.find((b) => b.id === m.botId);
    return bot
      ? [
          {
            value: bot.id,
            label: m.role && m.role !== bot.name ? `${bot.name} (${m.role})` : bot.name,
          },
        ]
      : [];
  });
  function patch(data: Partial<TeamFlowTask>) {
    if (task) {
      setDraft(updateFlowTask(draft, task.key, data));
      setError("");
    }
  }
  function publish() {
    const check = checkTeamFlow(draft, team.definition);
    if (!check.tasks) {
      select(check.key);
      setError(check.error);
      return;
    }
    save.run(true);
  }
  const number = (key: string) => draft.tasks.findIndex((t) => t.key === key) + 1;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.pending) close();
      }}
    >
      <DialogContent className="max-h-[90vh] gap-4 overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t`Workflow`}</DialogTitle>
        </DialogHeader>
        <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section className="flex min-w-0 flex-col gap-1">
            <SectionHeading as="h3">{t`Tasks`}</SectionHeading>
            {draft.tasks.map((item, i) => (
              <Button
                key={item.key}
                type="button"
                variant={item.key === task?.key ? "secondary" : "ghost"}
                aria-pressed={item.key === task?.key}
                disabled={busy}
                className="h-auto justify-start py-2 text-start"
                onClick={() => select(item.key)}
              >
                <span className="shrink-0 text-muted-foreground">{i + 1}</span>
                <span className="grid min-w-0 gap-1">
                  <span className="truncate">{item.purpose || t`New task`}</span>
                  {item.dependsOn.length ? (
                    <span className="flex items-center gap-1 text-body-sm text-muted-foreground">
                      {item.dependsOn.map(number).join(", ")}
                      <ArrowRight />
                      {i + 1}
                    </span>
                  ) : null}
                </span>
              </Button>
            ))}
            <Button
              variant="outline"
              disabled={busy || draft.tasks.length >= TEAM_ASSIGNMENT_LIMIT}
              onClick={() => {
                const next = addFlowTask(draft);
                setDraft(next);
                select(next.tasks.at(-1)!.key);
                setError("");
              }}
            >
              <Plus />
              {t`Add task`}
            </Button>
            {!draft.tasks.length ? (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setImporting(!importing)}
              >{t`Import structure`}</Button>
            ) : null}
            {importing && !draft.tasks.length ? (
              history.error ? (
                <Notice tone="error">{errorText(history.error)}</Notice>
              ) : history.data?.length === 0 ? (
                <span>{t`No completed requests`}</span>
              ) : (
                history.data?.map((item) => (
                  <Button
                    key={item.id}
                    disabled={busy}
                    variant="ghost"
                    onClick={() => load.run(item.id)}
                  >
                    <span className="truncate">{item.goal}</span>
                  </Button>
                ))
              )
            ) : null}
          </section>
          {task ? (
            <section key={task.key} className="grid min-w-0 content-start gap-3">
              <div className="flex items-center gap-2">
                <OptionSelect
                  aria-label={t`Assignee`}
                  placeholder={t`Assignee`}
                  value={task.botId || null}
                  options={workers}
                  disabled={busy}
                  onValueChange={(botId) => patch({ botId })}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={busy}
                  aria-label={t`Remove task`}
                  onClick={() => {
                    setDraft(removeFlowTask(draft, task.key));
                    select("");
                    setError("");
                  }}
                >
                  <Trash2 />
                </Button>
              </div>
              <Label htmlFor="flow-instruction">{t`Instructions`}</Label>
              <Textarea
                id="flow-instruction"
                value={task.purpose}
                disabled={busy}
                maxLength={1600}
                onChange={(e) => patch({ purpose: e.target.value })}
              />
              <Label htmlFor="flow-result">{t`Deliverable`}</Label>
              <Input
                id="flow-result"
                value={task.deliverable}
                disabled={busy}
                maxLength={1600}
                onChange={(e) => patch({ deliverable: e.target.value })}
              />
              <Label>
                <Checkbox
                  disabled={busy}
                  checked={!!task.useGoal}
                  onCheckedChange={(useGoal) => patch({ useGoal })}
                />
                {t`Include request text`}
              </Label>
              {draft.tasks.length > 1 ? (
                <>
                  <SectionHeading as="h3">{t`Depends on`}</SectionHeading>
                  {draft.tasks
                    .filter((parent) => parent !== task)
                    .map((parent) => (
                      <Label key={parent.key} className="min-w-0">
                        <Checkbox
                          checked={task.dependsOn.includes(parent.key)}
                          disabled={busy}
                          onCheckedChange={() =>
                            patch({
                              dependsOn: flowDependencies(task, parent.key),
                              when: task.when?.key === parent.key ? undefined : task.when,
                            })
                          }
                        />
                        <span className="truncate">
                          {number(parent.key)} {parent.purpose || t`New task`}
                        </span>
                      </Label>
                    ))}
                </>
              ) : null}
              <Rules task={task} tasks={draft.tasks} patch={patch} busy={busy} />
              <Disclosure
                summary={t`Required tools`}
                summaryClassName="text-body-sm text-muted-foreground"
              >
                <Input
                  aria-label={t`Required tools`}
                  defaultValue={task.requiredTools.join(", ")}
                  disabled={busy}
                  onChange={(e) =>
                    patch({
                      requiredTools: e.target.value
                        .split(",")
                        .map((v) => v.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </Disclosure>
            </section>
          ) : null}
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => save.run(false)}
          >{t`Save draft`}</Button>
          <Button disabled={busy || !draft.tasks.length} onClick={publish}>{t`Publish`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Rules({
  task,
  tasks,
  patch,
  busy,
}: {
  task: TeamFlowTask;
  tasks: TeamFlowTask[];
  patch: (value: Partial<TeamFlowTask>) => void;
  busy: boolean;
}) {
  const { t } = useLingui();
  const rules = teamFlowRules(task, tasks);
  const condition = task.criterion;
  function select(
    label: string,
    choices: { key: string; label: string }[],
    value: string,
    onChange: (key: string) => void,
  ) {
    return (
      <div className="grid min-w-0 gap-1">
        <span className="text-muted-foreground text-body-sm">{label}</span>
        <OptionSelect
          className="w-full min-w-0"
          aria-label={label}
          disabled={busy}
          options={choices.map((c) => ({ value: c.key, label: c.label }))}
          value={value}
          onValueChange={onChange}
        />
      </div>
    );
  }
  return (
    <>
      {rules.paths.length > 1 || task.when
        ? select(t`Run when`, rules.paths, rules.path, (v) => patch(rules.selectPath(v)))
        : null}
      <Disclosure
        summary={t`Conditions and repeats`}
        summaryClassName="text-body-sm text-muted-foreground"
      >
        <div className="grid min-w-0 gap-2 pt-2">
          {select(t`Condition`, rules.conditions, condition?.kind ?? "none", (v) =>
            patch(rules.setCondition(v)),
          )}
          {condition ? (
            <>
              <Input
                aria-label={t`Question`}
                placeholder={t`Question`}
                disabled={busy}
                maxLength={300}
                value={condition.question}
                onChange={(e) => patch({ criterion: { ...condition, question: e.target.value } })}
              />
              {select(t`If no, repeat from`, rules.starts, condition.repeatFrom ?? "-none", (v) =>
                patch(rules.setStart(v)),
              )}
              {condition.repeatFrom
                ? select(t`Maximum rounds`, rules.limits, String(condition.limit), (v) =>
                    patch({ criterion: { ...condition, limit: Number(v) } }),
                  )
                : null}
            </>
          ) : null}
        </div>
      </Disclosure>
    </>
  );
}
