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
import { teamFlowRules } from "@rakazo/i18n/activity";
import { useState } from "react";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { FormModalSheet } from "../native/form-modal-sheet";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

export function FlowEditor({
  team,
  bots,
  connected,
  state,
  close,
}: {
  team: BotTeam;
  bots: ListedBot[];
  connected: boolean;
  state: TeamFlowState;
  close: (version?: number) => void;
}) {
  const { t } = useLingui();
  const [revision] = useState(state.revision);
  const [draft, setDraft] = useState<TeamFlowDraft>(state.draft ?? { tasks: [] });
  const [selected, select] = useState("");
  const [importing, setImporting] = useState(false);
  const history = useScreenQuery(
    rpcQuery("botTeams/history", { teamId: team.id, status: "completed" }),
    { enabled: importing },
  );
  const onFailed = (e: Error) => Alert.alert(errorText(e, t`Try again.`));
  const cleanDraft = () => ({
    tasks: draft.tasks.map((task) => ({
      ...task,
      requiredTools: task.requiredTools.filter(Boolean),
    })),
  });
  const save = useSave<boolean, { revision: number; version?: number }>({
    save: (publish, send) =>
      send("botTeams/saveWorkflow", { teamId: team.id, draft: cleanDraft(), revision, publish }),
    stale: [rpcQuery("botTeams/workflow", { teamId: team.id }).queryKey.slice(0, -1)],
    onFailed,
    onSaved: ({ version }) => close(version),
  });
  const load = useSave<string, TeamExecution>({
    save: (id, send) => send("botTeams/execution", { id }),
    onFailed,
    onSaved: (run) => {
      if (!run.tasks.length || run.status !== "completed")
        return Alert.alert(t`No completed tasks`);
      const draft = flowStructure(run.tasks, team.definition);
      setDraft(draft);
      select(draft.tasks[0]!.key);
      setImporting(false);
    },
  });
  const disabled = !connected || save.pending || load.pending;
  const workers = directReports(team.definition).flatMap((m) => {
    const bot = bots.find((b) => b.id === m.botId);
    return bot
      ? [
          {
            key: bot.id,
            label: m.role && m.role !== bot.name ? `${bot.name} (${m.role})` : bot.name,
          },
        ]
      : [];
  });
  const publish = () => {
    const check = checkTeamFlow(cleanDraft(), team.definition);
    if (!check.tasks) {
      select(check.key);
      Alert.alert(check.error);
      return;
    }
    save.run(true);
  };
  return (
    <FormModalSheet
      title={t`Workflow`}
      busy={load.pending || save.pending}
      onClose={() => close()}
      confirmLabel={t`Save draft`}
      canConfirm={!disabled}
      onConfirm={() => save.run(false)}
      automaticallyAdjustKeyboardInsets
    >
      {draft.tasks.map((task, i) => {
        const patch = (data: Partial<TeamFlowTask>) =>
          setDraft(updateFlowTask(draft, task.key, data));
        const expanded = selected === task.key;
        const rules = teamFlowRules(task, draft.tasks);
        const condition = task.criterion;
        return (
          <SettingsGroup key={task.key}>
            <SettingsRow
              title={task.purpose || t`New task`}
              value={String(i + 1)}
              chevron={expanded ? "down" : "right"}
              onPress={() => select(expanded ? "" : task.key)}
            />
            {expanded ? (
              <>
                <MenuPicker
                  label={t`Assignee`}
                  choices={workers}
                  value={task.botId}
                  onChange={(botId) => patch({ botId })}
                />
                <SettingsInputRow
                  accessibilityLabel={t`Instructions`}
                  placeholder={t`Instructions`}
                  multiline
                  maxLength={1600}
                  editable={!disabled}
                  value={task.purpose}
                  onChangeText={(purpose) => patch({ purpose })}
                />
                <SettingsInputRow
                  accessibilityLabel={t`Deliverable`}
                  placeholder={t`Deliverable`}
                  maxLength={1600}
                  editable={!disabled}
                  value={task.deliverable}
                  onChangeText={(deliverable) => patch({ deliverable })}
                />
                <SettingsSwitch
                  label={t`Include request text`}
                  disabled={disabled}
                  value={!!task.useGoal}
                  onChange={(useGoal) => patch({ useGoal })}
                />
                <SettingsInputRow
                  accessibilityLabel={t`Required tools`}
                  placeholder={t`Required tools`}
                  maxLength={2400}
                  editable={!disabled}
                  value={task.requiredTools.join(",")}
                  onChangeText={(value) =>
                    patch({ requiredTools: value ? value.split(",").map((x) => x.trim()) : [] })
                  }
                />
                {draft.tasks.length > 1 ? <SettingsRow title={t`Depends on`} /> : null}
                {draft.tasks.flatMap((p, j) =>
                  p === task
                    ? []
                    : [
                        <SettingsSwitch
                          disabled={disabled}
                          key={p.key}
                          label={`${j + 1} ${p.purpose || t`New task`}`}
                          value={task.dependsOn.includes(p.key)}
                          onChange={() =>
                            patch({
                              dependsOn: flowDependencies(task, p.key),
                              when: task.when?.key === p.key ? undefined : task.when,
                            })
                          }
                        />,
                      ],
                )}
                {rules.paths.length > 1 || task.when ? (
                  <MenuPicker
                    label={t`Run when`}
                    disabled={disabled}
                    choices={rules.paths}
                    value={rules.path}
                    onChange={(v) => patch(rules.selectPath(v))}
                  />
                ) : null}
                <MenuPicker
                  label={t`Condition`}
                  disabled={disabled}
                  choices={rules.conditions}
                  value={condition?.kind ?? "none"}
                  onChange={(v) => patch(rules.setCondition(v))}
                />
                {condition ? (
                  <>
                    <SettingsInputRow
                      accessibilityLabel={t`Question`}
                      placeholder={t`Question`}
                      editable={!disabled}
                      maxLength={300}
                      value={condition.question}
                      onChangeText={(question) => patch({ criterion: { ...condition, question } })}
                    />
                    <MenuPicker
                      label={t`If no, repeat from`}
                      disabled={disabled}
                      choices={rules.starts}
                      value={condition.repeatFrom ?? "-none"}
                      onChange={(v) => patch(rules.setStart(v))}
                    />
                    {condition.repeatFrom ? (
                      <MenuPicker
                        label={t`Maximum rounds`}
                        disabled={disabled}
                        choices={rules.limits}
                        value={String(condition.limit)}
                        onChange={(v) => patch({ criterion: { ...condition, limit: Number(v) } })}
                      />
                    ) : null}
                  </>
                ) : null}
                <SettingsRow
                  title={t`Remove task`}
                  disabled={disabled}
                  onPress={() => {
                    setDraft(removeFlowTask(draft, task.key));
                    select("");
                  }}
                />
              </>
            ) : null}
          </SettingsGroup>
        );
      })}
      <SettingsGroup>
        <SettingsRow
          title={t`Add task`}
          disabled={disabled || draft.tasks.length >= TEAM_ASSIGNMENT_LIMIT}
          onPress={() => {
            const added = addFlowTask(draft);
            setDraft(added);
            select(added.tasks.at(-1)!.key);
          }}
        />
        {!draft.tasks.length ? (
          <SettingsRow
            title={t`Import structure`}
            disabled={disabled}
            chevron={importing ? "down" : "right"}
            onPress={() => setImporting(!importing)}
          />
        ) : null}
        {importing && !draft.tasks.length ? (
          history.data?.length === 0 ? (
            <SettingsRow title={t`No completed requests`} />
          ) : (
            history.data?.map((item) => (
              <SettingsRow
                key={item.id}
                title={item.goal}
                disabled={disabled}
                onPress={() => load.run(item.id)}
              />
            ))
          )
        ) : null}
        {draft.tasks.length ? (
          <SettingsRow title={t`Publish`} prominent disabled={disabled} onPress={publish} />
        ) : null}
      </SettingsGroup>
    </FormModalSheet>
  );
}
