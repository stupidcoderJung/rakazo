import { useLingui } from "@lingui/react/macro";
import type { ListedBot, TeamExecution, TeamOperation, TeamPlanTask } from "@rakazo/contracts";
import { dependentTasks, directReports, newClientId, taskOptions } from "@rakazo/core";
import { teamActionLabel } from "@rakazo/i18n/activity";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  OptionSelect,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

type Props = { run: TeamExecution; task?: TeamPlanTask; bots: ListedBot[]; offline: boolean };

export function TeamActions({ run, task, bots, offline }: Props) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const [choice, setChoice] = useState<Exclude<TeamOperation["action"], "budget">>();
  const [purpose, setPurpose] = useState(task?.purpose ?? "");
  const [botId, setBotId] = useState(task?.botId ?? "");
  const [clientNonce] = useState(newClientId);
  const save = useSave<TeamOperation>({
    save: (operation, rpc) =>
      rpc.botTeams.decide({ id: run.id, revision: run.revision, clientNonce, operation }),
    stale: [
      queries.botTeams.execution.key(),
      queries.botTeams.history.key(),
      queries.botTeams.list.key(),
      queries.botTeams.lead.key(),
    ],
    onFailed: (error) => {
      setChoice(undefined);
      toast.error(errorText(error, t`Could not update request`));
      void client.invalidateQueries({ queryKey: queries.botTeams.execution.key() });
    },
    onSaved: () => setChoice(undefined),
  });
  const available = task ? taskOptions(run, task) : [];
  const affected = task ? dependentTasks(run.tasks, task.key) : [];
  const options = bots
    .filter((b) => directReports(run.roster).some((m) => m.botId === b.id))
    .map((b) => ({ value: b.id, label: b.name }));
  const busy = save.pending || offline;
  const past = task?.attempts.slice(0, task.replacementPending ? undefined : -1) ?? [];
  function decide() {
    if (!choice) return;
    if (choice === "confirm") save.run({ action: choice });
    else if (task) {
      if (choice === "change") save.run({ action: choice, key: task.key, botId, purpose });
      else save.run({ action: choice, key: task.key });
    }
  }
  return (
    <>
      {task?.round ? (
        <span className="text-body-sm text-muted-foreground">{t`Round ${task.round}`}</span>
      ) : null}
      {task?.choicePending && task.criterion ? (
        <div className="grid gap-2">
          <p className="whitespace-pre-wrap break-words">{task.criterion.question}</p>
          {task.criterion.kind === "approval" ? (
            <span className="text-body-sm text-muted-foreground">{t`This only selects a path. No action is approved.`}</span>
          ) : null}
          <div className="flex gap-2">
            {(["yes", "no"] as const).map((action) => (
              <Button
                variant="outline"
                size="sm"
                key={action}
                disabled={
                  busy ||
                  !!run.pausedAt ||
                  !!task.paused ||
                  run.status === "cancelled" ||
                  run.status === "stopping"
                }
                onClick={() => save.run({ action, key: task.key })}
              >
                {teamActionLabel(action)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {task?.decisionReason ? (
        <p className="whitespace-pre-wrap break-words text-body-sm">{task.decisionReason}</p>
      ) : null}
      {task && available.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger disabled={busy} render={<Button variant="outline" size="sm" />}>
            {t`Task actions`}
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {available.map((action) => (
              <DropdownMenuItem key={action} onClick={() => setChoice(action)}>
                {teamActionLabel(action)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {!task && run.canStop && run.limitReason !== "calls" && run.limitReason !== "time" ? (
        <Button
          variant="outline"
          onClick={() => save.run({ action: run.pausedAt ? "resume" : "pause" })}
          disabled={busy}
        >
          {teamActionLabel(run.pausedAt ? "resume" : "pause")}
        </Button>
      ) : null}
      {!task && !run.confirmedAt && run.status === "completed" && run.tasks.length ? (
        <Button disabled={busy} onClick={() => setChoice("confirm")}>
          {teamActionLabel("confirm")}
        </Button>
      ) : null}
      {past.length ? (
        <Disclosure
          summary={t`Previous attempts`}
          summaryClassName="text-body-sm text-muted-foreground"
        >
          {past.map((attempt) => {
            const step = run.steps.find((s) => s.id === attempt.runId);
            return step ? (
              <div key={step.id} className="grid gap-2 border-t py-2 text-body-sm">
                <span className="font-medium">
                  {bots.find((b) => b.id === step.botId)?.name ?? t`Unavailable`}
                </span>
                <p className="whitespace-pre-wrap break-words text-muted-foreground">
                  {step.instruction}
                </p>
                <p className="whitespace-pre-wrap break-words">{step.result || step.error}</p>
              </div>
            ) : null;
          })}
        </Disclosure>
      ) : null}
      {choice ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !save.pending) setChoice(undefined);
          }}
        >
          <DialogContent className="gap-4 p-6" size="md">
            <DialogHeader>
              <DialogTitle>{teamActionLabel(choice)}</DialogTitle>
            </DialogHeader>
            {choice === "change" ? (
              <>
                <OptionSelect
                  aria-label={t`Assigned bot`}
                  options={options}
                  value={options.some((b) => b.value === botId) ? botId : null}
                  onValueChange={setBotId}
                />
                <Textarea
                  aria-label={t`Instructions`}
                  maxLength={1600}
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                />
              </>
            ) : (
              <p className="whitespace-pre-wrap break-words text-body-sm">
                {task?.purpose ?? run.goal}
              </p>
            )}
            {choice === "confirm" ? (
              <p className="text-body-sm text-muted-foreground">{t`This locks the result. Nothing will be sent.`}</p>
            ) : null}
            {choice === "stop" ? (
              <p className="text-body-sm text-muted-foreground">{t`Dependent tasks will wait. External actions may remain.`}</p>
            ) : null}
            {choice === "skip" ? (
              <p className="text-body-sm text-muted-foreground">{t`Continue without this result?`}</p>
            ) : null}
            {affected.length ? (
              <div className="grid gap-1 text-body-sm">
                <span className="text-muted-foreground">{t`Affected tasks`}</span>
                {affected.map((item) => (
                  <span key={item.key} className="break-words">
                    {item.purpose}
                  </span>
                ))}
              </div>
            ) : null}
            <DialogFooter>
              <Button
                variant="ghost"
                disabled={save.pending}
                onClick={() => setChoice(undefined)}
              >{t`Cancel`}</Button>
              <Button
                variant={choice === "stop" || choice === "skip" ? "destructive" : "default"}
                onClick={decide}
                disabled={
                  busy ||
                  (choice === "change" &&
                    (!purpose.trim() || !options.some((b) => b.value === botId)))
                }
              >
                {choice === "change" ? t`Save and rerun` : teamActionLabel(choice)}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
