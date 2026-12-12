import { useLingui } from "@lingui/react/macro";
import type {
  BotTeam,
  ListedBot,
  TeamExecution,
  TeamHistoryInput,
  TeamStep,
} from "@rakazo/contracts";
import {
  attachmentMaxBytes,
  attachmentMaxCount,
  THREAD_MESSAGE_TEXT_MAX_LENGTH,
  TICKET_TITLE_MAX_LENGTH,
} from "@rakazo/contracts";
import {
  currentTeamStep,
  draftMaterials,
  newClientId,
  partnerChoices,
  requestGraph,
  selectedDraftFiles,
  selectPartner,
  teamBudgetCents,
  teamTicket,
  teamTransfers,
} from "@rakazo/core";
import {
  formatRelativeTime,
  runStatusLabel,
  teamChangeLog,
  teamFlowChoices,
  teamHistoryChoices,
  teamHoldLabel,
  teamRoleLabel,
  teamStatusLabel,
  teamTaskLabel,
  teamTicketChoices,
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
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../settings/settings-group";
import { LoadingIndicator } from "../ui/loading-indicator";
import { MenuPicker } from "../ui/menu-picker";
import { TeamActions } from "./team-actions";
import { TeamSchedules } from "./team-schedules";
import { TeamBudgetInput, UsageDetails } from "./team-usage";
import { FlowEditor } from "./team-workflow";

type Props = { team: BotTeam; bots: ListedBot[]; onEdit: () => void; onClose: () => void };
export function TeamRequests({ team, bots, onEdit, onClose }: Props) {
  const { t, i18n } = useLingui();
  const [id, setId] = useState<string>();
  const [partners, setPartners] = useState<Pick<BotTeam, "id" | "version">[]>([]);
  const [invite, showInvite] = useState(false);
  const availablePartners = partnerChoices(team, useScreenQuery(rpcQuery("botTeams/list")).data);
  const [editingFlow, setEditingFlow] = useState(false);
  const [version, setVersion] = useState<number>();
  const flow = useScreenQuery(rpcQuery("botTeams/workflow", { teamId: team.id, version }));
  useSpaceChanges("botTeams", () => refreshRpcQueriesAfterInFlight("botTeams/workflow"), true);
  const [before, setBefore] = useState<string>();
  const [nonce, setNonce] = useState(newClientId);
  const [text, setText] = useState("");
  const [ticketKey, setTicketKey] = useState("none");
  const [publicTitle, setPublicTitle] = useState("");
  const [budget, setBudget] = useState("");
  const [limitOpen, setLimitOpen] = useState(false);
  const budgetCents = teamBudgetCents(budget);
  const [draft, setDraft] = useState<TeamExecution>();
  const [filter, setFilter] = useState<Pick<TeamHistoryInput, "status" | "days">>({});
  const choices = teamHistoryChoices();
  const source = draft ? draftMaterials(draft, team.definition) : null;
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const reusable = selectedFiles.filter((id) =>
    source?.files.some((f) => f.id === id && f.available),
  );
  const [files, setFiles] = useState<PickedAttachment[]>([]);
  function loadDraft(request?: TeamExecution) {
    setDraft(request);
    setSelectedFiles([]);
    setText(request?.goal ?? "");
    setFiles([]);
    setBudget("");
    setTicketKey("none");
    setPublicTitle("");
    setLimitOpen(false);
    setNonce(newClientId());
    setId(undefined);
  }
  const me = useScreenQuery(rpcQuery("me"));
  const board = me.data?.labs?.includes("board") ?? false;
  const available = useScreenQuery(rpcQuery("tickets/list", { forTeam: true }), {
    enabled: board && !id,
  });
  const ticket = teamTicket(board, ticketKey, publicTitle);
  const connected = useSpaceConnected();
  const read = rpcQuery("botTeams/history", { teamId: team.id, before, ...filter });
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
        artifactIds: [...reusable, ...uploads.map((item) => item.id)],
        sourceExecutionId: draft?.id,
        workflowVersion: version,
        partners: !version && partners.length ? partners : undefined,
        ticket: ticket ?? undefined,
      });
    },
    onSaved: (result) => {
      setDraft(undefined);
      setSelectedFiles([]);
      setText("");
      setBudget("");
      setPartners([]);
      setTicketKey("none");
      setPublicTitle("");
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
        files.length + reusable.length,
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
  if (editingFlow && flow.data)
    return (
      <FlowEditor
        team={team}
        bots={bots}
        state={flow.data}
        connected={connected}
        close={(v) => {
          if (v) {
            setVersion(v);
            setNonce(newClientId());
          }
          setEditingFlow(false);
        }}
      />
    );
  return (
    <FormModalSheet
      title={team.definition.name}
      onClose={onClose}
      busy={start.pending}
      automaticallyAdjustKeyboardInsets
      confirmLabel={!id && !team.archived && lead ? t`Start` : undefined}
      canConfirm={
        connected &&
        !!text.trim() &&
        !history.error &&
        ticket !== null &&
        budgetCents !== undefined &&
        files.length + reusable.length <= attachmentMaxCount(me.data)
      }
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
              onDraft={team.archived ? undefined : loadDraft}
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
              {source ? (
                <>
                  <SettingsRow
                    title={t`From a previous request`}
                    value={t`Discard draft`}
                    disabled={start.pending}
                    onPress={() => loadDraft()}
                  />
                  {source.changes.map((c) => (
                    <SettingsRow
                      key={c.botId}
                      title={bots.find((b) => b.id === c.botId)?.name ?? t`Unavailable`}
                      detail={`${teamRoleLabel(c.from, c.wasLead)} → ${teamRoleLabel(c.to, c.lead)}`}
                    />
                  ))}
                  {source.files.map((file) =>
                    file.available ? (
                      <SettingsSwitch
                        key={file.id}
                        label={file.name}
                        disabled={start.pending}
                        value={reusable.includes(file.id)}
                        onChange={(on) => {
                          setSelectedFiles(selectedDraftFiles(reusable, file.id, on));
                          setNonce(newClientId());
                        }}
                      />
                    ) : (
                      <SettingsRow key={file.id} title={file.name} value={t`Unavailable`} />
                    ),
                  )}
                </>
              ) : null}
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
              {board ? (
                <>
                  <MenuPicker
                    label={t`Board ticket`}
                    value={ticketKey}
                    choices={teamTicketChoices(available.data?.tickets).map((c) => ({
                      key: c.value,
                      label: c.label,
                    }))}
                    onChange={(key) => {
                      setTicketKey(key);
                      setNonce(newClientId());
                    }}
                  />
                  {ticketKey === "new" ? (
                    <SettingsInputRow
                      accessibilityLabel={t`Public ticket title`}
                      placeholder={t`Public ticket title`}
                      value={publicTitle}
                      maxLength={TICKET_TITLE_MAX_LENGTH}
                      editable={!start.pending}
                      onChangeText={(title) => {
                        setPublicTitle(title);
                        setNonce(newClientId());
                      }}
                    />
                  ) : null}
                </>
              ) : null}
              {flow.data?.versions.length ? (
                <MenuPicker
                  label={t`Workflow`}
                  choices={teamFlowChoices(flow.data.versions).map((c) => ({
                    key: c.value,
                    label: c.label,
                  }))}
                  value={version?.toString() ?? "auto"}
                  onChange={(v) => {
                    setVersion(v === "auto" ? undefined : Number(v));
                    setPartners([]);
                    setNonce(newClientId());
                  }}
                />
              ) : null}
              {version
                ? flow.data?.published?.tasks.map((task) => (
                    <SettingsRow
                      key={task.key}
                      title={task.purpose}
                      value={bots.find((b) => b.id === task.botId)?.name ?? t`Unavailable`}
                      detail={task.useGoal ? t`Includes request text` : undefined}
                    />
                  ))
                : null}
              {version ? (
                <TeamSchedules
                  team={team}
                  version={version}
                  disabled={!connected || start.pending}
                />
              ) : null}
              {!version && availablePartners.length ? (
                <>
                  <SettingsRow
                    title={t`Invite teams`}
                    chevron={invite ? "down" : "right"}
                    onPress={() => showInvite(!invite)}
                  />
                  {invite
                    ? availablePartners.map((p) => {
                        const checked = partners.some((item) => item.id === p.id);
                        return (
                          <SettingsSwitch
                            key={p.id}
                            label={p.definition.name}
                            value={checked}
                            disabled={
                              !connected || start.pending || (!checked && partners.length >= 5)
                            }
                            onChange={(on) => {
                              setPartners(selectPartner(partners, p, on));
                              setNonce(newClientId());
                            }}
                          />
                        );
                      })
                    : null}
                </>
              ) : null}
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
            {team.canEdit && !team.archived && flow.data ? (
              <SettingsRow
                title={t`Workflow`}
                disabled={start.pending}
                chevron="right"
                onPress={() => setEditingFlow(true)}
              />
            ) : null}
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
          {history.data?.length || before || filter.days || filter.status ? (
            <SettingsGroup label={t`My requests`}>
              <MenuPicker
                label={t`Period`}
                value={filter.days?.toString() ?? "all"}
                choices={choices.periods.map((c) => ({ key: c.value, label: c.label }))}
                onChange={(period) => {
                  setFilter({
                    ...filter,
                    days:
                      period === "all" ? undefined : (Number(period) as TeamHistoryInput["days"]),
                  });
                  setBefore(undefined);
                }}
              />
              <MenuPicker
                label={t`Status`}
                value={filter.status ?? "all"}
                choices={choices.statuses.map((c) => ({ key: c.value, label: c.label }))}
                onChange={(status) => {
                  setFilter({
                    ...filter,
                    status: status === "all" ? undefined : (status as TeamExecution["status"]),
                  });
                  setBefore(undefined);
                }}
              />
              {history.data?.length === 0 ? <SettingsRow title={t`No matching requests`} /> : null}
              {history.data?.map((item) => (
                <SettingsRow
                  key={item.id}
                  title={item.goal || t`Request unavailable`}
                  detail={formatRelativeTime(item.createdAt, i18n.locale)}
                  value={teamStatusLabel(item.status)}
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
  onDraft,
}: {
  onDraft?: (run: TeamExecution) => void;
  stepId?: string;
  run: TeamExecution;
  bots: ListedBot[];
  onClose: () => void;
  connected: boolean;
}) {
  const { t, i18n } = useLingui();
  const [edge, setEdge] = useState<string>();
  const [showHistory, setShowHistory] = useState(false);
  const [selected, setSelected] = useState<string | undefined>(stepId);
  const stop = useSave({
    save: (_, send) => send("botTeams/stop", { id: run.id }),
    stale: [
      rpcQuery("botTeams/execution", { id: run.id }).queryKey,
      rpcQuery("botTeams/list").queryKey,
    ],
    onFailed: (error) => Alert.alert(errorText(error, t`Could not stop request`)),
  });
  const graph = requestGraph(run, selected);
  const name = (step: TeamStep) => bots.find((b) => b.id === step.botId)?.name ?? t`Unavailable`;
  return (
    <>
      {run.leadUnavailable && run.status !== "completed" && run.status !== "cancelled" ? (
        <SettingsRow title={t`Lead unavailable. New assignments are blocked.`} />
      ) : null}
      {run.cycleBlocked ? (
        <SettingsRow title={t`Blocked a request back to a parent team.`} />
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
        const from = parents.find((p) => p.step.id === edge);
        const deliveries = from ? teamTransfers(from, node) : [];
        const children = graph.filter((n) => n.inputs.includes(step.id));
        return (
          <SettingsGroup key={step.id}>
            <SettingsRow
              title={node.partner?.name ?? name(step)}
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
                    chevron={from === parent ? "down" : "right"}
                    onPress={() => setEdge(from === parent ? undefined : parent.step.id)}
                  />
                ))}
                {from ? (
                  <>
                    <SettingsRow
                      title={from.task?.purpose ?? name(from.step)}
                      chevron="right"
                      onPress={() => {
                        setEdge(undefined);
                        setSelected(from.step.id);
                      }}
                    />
                    {!deliveries.length ? <SettingsRow title={t`No messages`} /> : null}
                    {deliveries.flatMap((d) => [
                      <SettingsRow
                        key={d.id}
                        title={`${bots.find((b) => b.id === d.from)?.name ?? t`Unavailable`} → ${bots.find((b) => b.id === d.to)?.name ?? t`Unavailable`}`}
                        value={new Date(d.at).toLocaleString(i18n.locale)}
                        detail={d.text}
                        onPress={() => {
                          onClose();
                          router.push({
                            pathname: "/thread",
                            params: { botId: d.to, messageId: d.id },
                          });
                        }}
                      />,
                      ...d.files.map((file) => (
                        <SettingsRow
                          key={d.id + file.id}
                          title={file.name}
                          onPress={() => {
                            onClose();
                            router.push({ pathname: "/artifact", params: { artifactId: file.id } });
                          }}
                        />
                      )),
                    ])}
                  </>
                ) : null}
                {node.messages
                  .flatMap((message) => message.files ?? [])
                  .map((file) => (
                    <SettingsRow
                      key={file.id}
                      title={file.name}
                      onPress={() => {
                        onClose();
                        router.push({ pathname: "/artifact", params: { artifactId: file.id } });
                      }}
                    />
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
      <SettingsGroup>
        <SettingsRow
          title={t`Request history`}
          chevron={showHistory ? "down" : "right"}
          onPress={() => setShowHistory(!showHistory)}
        />
        {showHistory ? (
          <>
            {run.workflowVersion ? (
              <SettingsRow title={t`Workflow`} value={`v${run.workflowVersion}`} />
            ) : null}
            {run.sourceExecutionId ? (
              <SettingsRow
                title={t`Original request`}
                onPress={() => {
                  onClose();
                  router.push({
                    pathname: "/bot-teams/request",
                    params: { id: run.sourceExecutionId! },
                  });
                }}
              />
            ) : null}
            {onDraft && run.goal ? (
              <SettingsRow
                title={t`Use as draft`}
                disabled={!connected}
                onPress={() => onDraft(run)}
              />
            ) : null}
            <SettingsRow title={run.roster.name} value={`v${run.version}`} />
            {run.roster.members.map((m, i) => (
              <SettingsRow
                key={m.botId}
                title={bots.find((b) => b.id === m.botId)?.name ?? t`Unavailable`}
                detail={teamRoleLabel(m.role, i === 0)}
              />
            ))}
            {teamChangeLog(run, (id) => bots.find((b) => b.id === id)?.name ?? t`Unavailable`).map(
              ({ at, title, detail, target }, i) => (
                <SettingsRow
                  key={at + i}
                  title={title}
                  detail={detail}
                  value={new Date(at).toLocaleString(i18n.locale)}
                  onPress={
                    target
                      ? () => {
                          onClose();
                          router.push({ pathname: "/thread", params: target });
                        }
                      : undefined
                  }
                />
              ),
            )}
          </>
        ) : null}
      </SettingsGroup>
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
