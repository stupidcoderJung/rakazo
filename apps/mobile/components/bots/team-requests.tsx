import { useLingui } from "@lingui/react/macro";
import type { BotTeam, ListedBot, TeamExecution, TeamStep } from "@rakazo/contracts";
import {
  attachmentMaxBytes,
  attachmentMaxCount,
  THREAD_MESSAGE_TEXT_MAX_LENGTH,
} from "@rakazo/contracts";
import { currentTeamStep, newClientId, teamBudgetCents, teamGraph } from "@rakazo/core";
import {
  formatRelativeTime,
  runStatusLabel,
  teamHoldLabel,
  teamTaskLabel,
} from "@rakazo/i18n/activity";
import { router } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { useSpaceChanges, useSpaceConnected } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import type { PickedAttachment } from "../../lib/composer/pick-attachments";
import { pickDocuments } from "../../lib/composer/pick-attachments";
import { refreshRpcQueriesAfterInFlight, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { FormModalSheet } from "../native/form-modal-sheet";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";
import { LoadingIndicator } from "../ui/loading-indicator";
import { TeamActions } from "./team-actions";
import { TeamBudgetInput, UsageDetails } from "./team-usage";

type Props = { team: BotTeam; bots: ListedBot[]; onEdit: () => void; onClose: () => void };
export function TeamRequests({ team, bots, onEdit, onClose }: Props) {
  const { t, i18n } = useLingui();
  const [id, setId] = useState<string>();
  const [before, setBefore] = useState<string>();
  const [nonce, setNonce] = useState(newClientId);
  const [text, setText] = useState("");
  const [budget, setBudget] = useState("");
  const [limitOpen, setLimitOpen] = useState(false);
  const budgetCents = teamBudgetCents(budget);
  const [files, setFiles] = useState<PickedAttachment[]>([]);
  const me = useScreenQuery(rpcQuery("me"));
  const connected = useSpaceConnected();
  const read = rpcQuery("botTeams/history", { teamId: team.id, before });
  const history = useScreenQuery(read);
  const current = useScreenQuery(rpcQuery("botTeams/execution", { id: id ?? "" }), {
    enabled: !!id,
  });
  useSpaceChanges(
    "runs",
    () => {
      void refreshRpcQueriesAfterInFlight("botTeams/history");
      if (id) void refreshRpcQueriesAfterInFlight("botTeams/execution");
    },
    true,
  );
  const failed = (error: Error) => Alert.alert(errorText(error, t`Try again.`));
  const botId = team.definition.members[0]!.botId;
  const lead = bots.find((b) => b.id === botId);
  const start = useSave({
    save: async (_, send) => {
      const uploads = await Promise.all(
        files.map((file) =>
          send("artifacts/create", {
            botId,
            name: file.name,
            mimeType: file.mimeType,
            contentBase64: file.contentBase64,
            clientNonce: `attachment:${botId}:${file.id}`,
          }),
        ),
      );
      return send("botTeams/start", {
        id: team.id,
        version: team.version,
        budgetCents,
        text,
        clientNonce: nonce,
        artifactIds: uploads.map((item) => item.id),
      });
    },
    onSaved: (result) => {
      setText("");
      setBudget("");
      setLimitOpen(false);
      setFiles([]);
      setNonce(newClientId());
      setBefore(undefined);
      setId(result.executionId);
    },
    onFailed: failed,
    stale: [read.queryKey, rpcQuery("botTeams/list").queryKey],
  });
  const addFiles = async () => {
    try {
      const picked = await pickDocuments(
        files.length,
        attachmentMaxBytes(me.data),
        attachmentMaxCount(me.data),
      );
      setFiles([...files, ...picked.attachments]);
      setNonce(newClientId());
      if (picked.skipped.length)
        Alert.alert(
          t`Some files could not be attached`,
          picked.skipped.map((f) => f.name).join("\n"),
        );
    } catch (error) {
      Alert.alert(errorText(error, t`Could not open files.`));
    }
  };
  return (
    <FormModalSheet
      title={team.definition.name}
      onClose={onClose}
      busy={start.pending}
      automaticallyAdjustKeyboardInsets
      confirmLabel={!id && !team.archived && lead ? t`Start` : undefined}
      canConfirm={connected && !!text.trim() && !history.error && budgetCents !== undefined}
      onConfirm={() => start.run()}
    >
      {!connected ? <SettingsRow title={t`Reconnecting…`} /> : null}
      {id ? (
        <>
          <SettingsGroup>
            <SettingsRow title={t`Requests`} onPress={() => setId(undefined)} />
          </SettingsGroup>
          {current.error ? (
            <SettingsRow
              title={errorText(current.error, t`Try again.`)}
              onPress={() => void current.refetch()}
            />
          ) : current.data?.teamId === team.id ? (
            <TeamExecutionView
              key={id}
              run={current.data}
              bots={bots}
              onClose={onClose}
              connected={connected && !current.isFetching}
            />
          ) : (
            <LoadingIndicator />
          )}
        </>
      ) : (
        <>
          {!team.archived && lead ? (
            <SettingsGroup label={lead.name}>
              <SettingsInputRow
                multiline
                accessibilityLabel={t`Team request`}
                placeholder={t`Team request`}
                value={text}
                editable={!start.pending}
                maxLength={THREAD_MESSAGE_TEXT_MAX_LENGTH}
                onChangeText={(value) => {
                  setText(value);
                  setNonce(newClientId());
                }}
              />
              {files.map((file) => (
                <SettingsRow
                  key={file.id}
                  title={file.name}
                  value={t`Remove`}
                  disabled={start.pending}
                  onPress={() => {
                    setFiles(files.filter((f) => f.id !== file.id));
                    setNonce(newClientId());
                  }}
                />
              ))}
              <SettingsRow
                title={t`Attach files`}
                disabled={start.pending}
                onPress={() => void addFiles()}
              />
              <SettingsRow
                title={t`Model budget`}
                chevron={limitOpen ? "down" : "right"}
                value={budget || undefined}
                onPress={() => setLimitOpen(!limitOpen)}
              />
              {limitOpen ? (
                <TeamBudgetInput
                  value={budget}
                  disabled={start.pending}
                  onChange={(value) => {
                    setBudget(value);
                    setNonce(newClientId());
                  }}
                />
              ) : null}
            </SettingsGroup>
          ) : null}
          <SettingsGroup>
            <SettingsRow
              title={team.canEdit ? t`Edit team` : t`Members`}
              disabled={start.pending}
              chevron="right"
              onPress={onEdit}
            />
          </SettingsGroup>
          {history.error ? (
            <SettingsRow
              title={errorText(history.error, t`Try again.`)}
              onPress={() => void history.refetch()}
            />
          ) : null}
          {history.data?.length || before ? (
            <SettingsGroup label={t`Requests`}>
              {history.data?.map((item) => (
                <SettingsRow
                  key={item.id}
                  title={item.goal || t`Request unavailable`}
                  detail={formatRelativeTime(item.createdAt, i18n.locale)}
                  chevron="right"
                  disabled={start.pending}
                  onPress={() => setId(item.id)}
                />
              ))}
              {before ? (
                <SettingsRow title={t`Latest`} onPress={() => setBefore(undefined)} />
              ) : null}
              {history.data?.length === 30 ? (
                <SettingsRow title={t`Older`} onPress={() => setBefore(history.data?.at(-1)?.id)} />
              ) : null}
            </SettingsGroup>
          ) : null}
        </>
      )}
    </FormModalSheet>
  );
}

export function TeamExecutionView({
  run,
  bots,
  onClose,
  connected,
  stepId,
}: {
  stepId?: string;
  run: TeamExecution;
  bots: ListedBot[];
  onClose: () => void;
  connected: boolean;
}) {
  const { t, i18n } = useLingui();
  const [selected, setSelected] = useState<string | undefined>(stepId);
  const stop = useSave({
    save: (_, send) => send("botTeams/stop", { id: run.id }),
    stale: [
      rpcQuery("botTeams/execution", { id: run.id }).queryKey,
      rpcQuery("botTeams/list").queryKey,
    ],
    onFailed: (error) => Alert.alert(errorText(error, t`Could not stop request`)),
  });
  const graph = teamGraph(run.steps, run.tasks);
  const name = (step: TeamStep) => bots.find((b) => b.id === step.botId)?.name ?? t`Unavailable`;
  return (
    <>
      {run.leadUnavailable && run.status !== "completed" && run.status !== "cancelled" ? (
        <SettingsRow title={t`Lead unavailable. New assignments are blocked.`} />
      ) : null}
      {run.limitReason ? <SettingsRow title={teamHoldLabel(run.limitReason)} /> : null}
      <UsageDetails
        key={`usage.${run.revision}`}
        usage={run.usage}
        run={run}
        connected={connected}
      />
      <TeamActions key={run.revision} run={run} bots={bots} connected={connected} />
      {graph.map((node) => {
        const { step } = node;
        const active = currentTeamStep(node);
        const expanded =
          step.id === selected ||
          node.messages.some((m) => m.id === selected) ||
          (!!node.task &&
            selected === `pending.${node.task.key}` &&
            node.task.attempts[0]?.runId === step.id);
        const parents = graph.filter((n) => node.inputs.includes(n.step.id));
        const children = graph.filter((n) => n.inputs.includes(step.id));
        return (
          <SettingsGroup key={step.id}>
            <SettingsRow
              title={name(step)}
              detail={
                node.task?.purpose ??
                (step.intent === "result" ? t`Review` : step.instruction.slice(0, 100))
              }
              value={teamTaskLabel(node.task, node.planned, active.status)}
              chevron={expanded ? "down" : "right"}
              accessibilityState={{ expanded }}
              onPress={() => setSelected(expanded ? undefined : step.id)}
            />
            {expanded ? (
              <>
                {node.messages.some((s) => s.outcomeUnknown) ? (
                  <SettingsRow title={t`Check the external action before retrying.`} />
                ) : null}
                {active.error ? <SettingsRow title={active.error} /> : null}
                {node.task ? (
                  <TeamActions
                    key={run.revision}
                    run={run}
                    task={node.task}
                    bots={bots}
                    connected={connected}
                  />
                ) : null}
                {node.task ? <SettingsRow title={node.task.deliverable} /> : null}
                {parents.map((parent) => (
                  <SettingsRow
                    key={parent.step.id}
                    title={t`From ${name(parent.step)}`}
                    onPress={() => setSelected(parent.step.id)}
                  />
                ))}
                {node.messages
                  .flatMap((message) => message.files ?? [])
                  .map((file) => (
                    <SettingsRow key={file.id} title={file.name} />
                  ))}
                {node.messages.flatMap((message, i) => [
                  <SettingsRow
                    key={message.id}
                    title={
                      (message.instruction !== node.messages[i - 1]?.result &&
                        message.instruction) ||
                      name(message)
                    }
                    detail={message.result || undefined}
                    value={new Date(message.startedAt ?? message.createdAt).toLocaleString(
                      i18n.locale,
                    )}
                  />,
                  message.usage?.calls ? (
                    <UsageDetails
                      key={`usage.${message.id}`}
                      usage={message.usage}
                      connected={connected}
                    />
                  ) : null,
                  ...(message.timeline ?? []).map((attempt, i) => (
                    <SettingsRow
                      key={`${message.id}.${i}`}
                      title={attempt.status ? runStatusLabel(attempt.status) : t`Interrupted`}
                      detail={[attempt.start, attempt.end]
                        .filter(Boolean)
                        .map((when) => new Date(when!).toLocaleTimeString(i18n.locale))
                        .join(" – ")}
                    />
                  )),
                ])}
                {children.map((n) => (
                  <SettingsRow
                    key={n.step.id}
                    title={t`To ${name(n.step)}`}
                    onPress={() => setSelected(n.step.id)}
                  />
                ))}
                <SettingsRow
                  title={
                    active.needsApproval
                      ? t`Review approval`
                      : active.status.startsWith("waiting")
                        ? t`Respond in chat`
                        : t`Open chat`
                  }
                  onPress={() => {
                    onClose();
                    router.push({
                      pathname: "/thread",
                      params: {
                        botId: active.botId,
                        name: name(active),
                        messageId: active.actionMessageId ?? active.sourceMessageId ?? undefined,
                      },
                    });
                  }}
                />
              </>
            ) : null}
          </SettingsGroup>
        );
      })}
      {run.canStop ? (
        <SettingsGroup>
          <SettingsRow
            destructive
            title={stop.pending ? t`Stopping…` : t`Stop request`}
            disabled={stop.pending || !connected}
            onPress={() =>
              Alert.alert(
                t`Stop this request?`,
                t`Work already done and external actions may remain.`,
                [
                  { text: t`Cancel`, style: "cancel" },
                  { text: t`Stop`, style: "destructive", onPress: () => stop.run() },
                ],
              )
            }
          />
        </SettingsGroup>
      ) : null}
    </>
  );
}
