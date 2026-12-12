import { useLingui } from "@lingui/react/macro";
import type { ListedBot, TeamExecution, TeamOperation, TeamPlanTask } from "@rakazo/contracts";
import { dependentTasks, directReports, newClientId, taskOptions } from "@rakazo/core";
import { teamActionLabel } from "@rakazo/i18n/activity";
import { useState } from "react";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { refreshRpcQueriesAfterInFlight, rpcQuery, useSave } from "../../lib/query/query";
import { SettingsInputRow, SettingsRow } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

export function TeamActions({
  run,
  task,
  bots,
  connected,
}: {
  run: TeamExecution;
  task?: TeamPlanTask;
  bots: ListedBot[];
  connected: boolean;
}) {
  const { t } = useLingui();
  const [clientNonce] = useState(newClientId);
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [purpose, setPurpose] = useState(task?.purpose ?? "");
  const [botId, setBotId] = useState(task?.botId ?? "");
  const save = useSave<TeamOperation>({
    save: (operation, send) =>
      send("botTeams/decide", { id: run.id, revision: run.revision, operation, clientNonce }),
    stale: [
      rpcQuery("botTeams/execution", { id: run.id }).queryKey,
      rpcQuery("botTeams/list").queryKey,
    ],
    onFailed: (error) => {
      Alert.alert(errorText(error, t`Could not update request`));
      void refreshRpcQueriesAfterInFlight("botTeams/execution");
    },
  });
  const busy = save.pending || !connected;
  function verify(operation: TeamOperation) {
    const children = task ? dependentTasks(run.tasks, task.key) : [];
    const action = operation.action;
    const label = action === "change" ? t`Save and rerun` : teamActionLabel(action);
    Alert.alert(
      label,
      [
        task?.purpose ?? run.goal,
        action === "confirm"
          ? t`This locks the result. Nothing will be sent.`
          : action === "skip"
            ? t`Continue without this result?`
            : action === "stop"
              ? t`Dependent tasks will wait. External actions may remain.`
              : "",
        children.length ? t`Affected tasks` : "",
        ...children.map((c) => c.purpose),
      ]
        .filter(Boolean)
        .join("\n"),
      [
        { text: t`Cancel`, style: "cancel" },
        {
          text: label,
          style: action === "stop" || action === "skip" ? "destructive" : "default",
          onPress: () => save.run(operation),
        },
      ],
    );
  }
  if (!task && run.canStop && run.limitReason !== "time" && run.limitReason !== "calls")
    return (
      <SettingsRow
        title={teamActionLabel(run.pausedAt ? "resume" : "pause")}
        value={
          run.pausedAt
            ? run.steps.some((s) => s.status === "running" || s.status === "leased")
              ? t`Pausing…`
              : t`Paused`
            : undefined
        }
        disabled={busy}
        onPress={() => save.run({ action: run.pausedAt ? "resume" : "pause" })}
      />
    );
  if (!task)
    return run.confirmedAt ? (
      <SettingsRow title={t`Confirmed`} />
    ) : run.tasks.length && run.status === "completed" ? (
      <SettingsRow
        title={teamActionLabel("confirm")}
        disabled={busy}
        onPress={() => verify({ action: "confirm" })}
      />
    ) : null;
  const actions = taskOptions(run, task);
  const past = task.attempts.slice(0, task.replacementPending ? undefined : -1);
  const choices = bots
    .filter((b) => directReports(run.roster).some((m) => m.botId === b.id))
    .map((b) => ({ key: b.id, label: b.name }));
  return (
    <>
      {task.round ? <SettingsRow title={t`Round ${task.round}`} /> : null}
      {task.choicePending && task.criterion ? (
        <>
          <SettingsRow
            title={task.criterion.question}
            detail={
              task.criterion.kind === "approval"
                ? t`This only selects a path. No action is approved.`
                : undefined
            }
          />
          {(["yes", "no"] as const).map((action) => (
            <SettingsRow
              key={action}
              title={teamActionLabel(action)}
              disabled={
                busy ||
                !!run.pausedAt ||
                !!task.paused ||
                run.status === "cancelled" ||
                run.status === "stopping"
              }
              onPress={() => save.run({ action, key: task.key })}
            />
          ))}
        </>
      ) : null}
      {task.decisionReason ? <SettingsRow title={task.decisionReason} /> : null}
      {editing ? (
        <>
          <MenuPicker label={t`Assigned bot`} choices={choices} value={botId} onChange={setBotId} />
          <SettingsInputRow
            accessibilityLabel={t`Instructions`}
            multiline
            maxLength={1600}
            value={purpose}
            onChangeText={setPurpose}
          />
          <SettingsRow
            title={t`Save and rerun`}
            disabled={busy || !purpose.trim() || !choices.some((b) => b.key === botId)}
            onPress={() => verify({ action: "change", key: task.key, purpose, botId })}
          />
          <SettingsRow title={t`Cancel`} onPress={() => setEditing(false)} />
        </>
      ) : actions.length ? (
        <MenuPicker
          label={t`Task actions`}
          disabled={busy}
          value=""
          placeholder=""
          choices={actions.map((action) => ({
            key: action,
            label: teamActionLabel(action),
            destructive: action === "stop" || action === "skip",
          }))}
          onChange={(value) => {
            const action = actions.find((a) => a === value);
            if (action === "change") setEditing(true);
            else if (action) verify({ action, key: task.key });
          }}
        />
      ) : null}
      {past.length ? (
        <SettingsRow
          title={t`Previous attempts`}
          chevron={history ? "down" : "right"}
          onPress={() => setHistory(!history)}
        />
      ) : null}
      {history
        ? past.map((a) => {
            const step = run.steps.find((s) => s.id === a.runId);
            return step ? (
              <SettingsRow
                key={step.id}
                title={step.instruction}
                detail={step.result || step.error || undefined}
              />
            ) : null;
          })
        : null}
    </>
  );
}
