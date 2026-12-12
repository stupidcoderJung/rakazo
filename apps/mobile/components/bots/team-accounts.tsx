import { useLingui } from "@lingui/react/macro";
import { useRepositoryInput } from "@rakazo/chat-ui/hooks";
import type {
  ListedBot,
  WorkspaceAccount,
  WorkspaceChange,
  WorkspaceService,
} from "@rakazo/contracts";
import {
  accessChoices,
  workspaceBotOptions,
  workspaceEventLabel,
  workspaceServiceChoices,
} from "@rakazo/i18n/activity";
import { router } from "expo-router";
import { Fragment, useState } from "react";
import { Alert } from "react-native";
import { useSpaceChanges, useSpaceConnected } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { refreshRpcQueriesAfterInFlight, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { FormModalSheet } from "../native/form-modal-sheet";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

export function TeamAccounts({
  bots,
  openPage,
}: {
  bots: ListedBot[];
  openPage: (id: string) => void;
}) {
  const { t } = useLingui();
  const info = useScreenQuery(rpcQuery("botTeams/accounts"));
  useSpaceChanges("botTeams", () => refreshRpcQueriesAfterInFlight("botTeams/accounts"), true);
  const [service, pickService] = useState<WorkspaceService>("wiki");
  const [id, select] = useState("");
  const accounts = info.data?.accounts ?? [];
  const options = workspaceBotOptions(bots, accounts);
  if (!info.data?.canManage || !options.length) return null;
  const active = options.find((o) => o.value === id);
  const account = accounts.find((a) => a.botId === id && a.service === service);
  return (
    <>
      <SettingsRow
        title={t`Bot access`}
        chevron="right"
        onPress={() => select(options[0]!.value)}
      />
      {active ? (
        <FormModalSheet title={t`Bot access`} onClose={() => select("")}>
          <SettingsGroup>
            <MenuPicker
              label={t`Bot`}
              choices={options.map((o) => ({ key: o.value, label: o.label }))}
              value={id}
              onChange={select}
            />
            <MenuPicker
              label={t`Service`}
              choices={workspaceServiceChoices().map((o) => ({ key: o.value, label: o.label }))}
              value={service}
              onChange={(v) => pickService(v === "repository" ? "repository" : "wiki")}
            />
          </SettingsGroup>
          <AccountForm
            key={JSON.stringify([id, service, account?.version])}
            service={service}
            botId={id}
            account={account}
            active={active.active}
            close={() => select("")}
            openPage={(target) => {
              select("");
              openPage(target);
            }}
          />
        </FormModalSheet>
      ) : null}
    </>
  );
}
function AccountForm({
  service,
  botId,
  account,
  active,
  close,
  openPage,
}: {
  service: WorkspaceService;
  botId: string;
  account?: WorkspaceAccount;
  active: boolean;
  close: () => void;
  openPage: (id: string) => void;
}) {
  const { t } = useLingui();
  const connected = useSpaceConnected();
  const credentials = useRepositoryInput(service, account);
  const remote = service === "repository";
  const version = account?.version ?? 0;
  const [access, choose] = useState(account?.access ?? "read");
  const [history, show] = useState(false);
  const [cursor, older] = useState<string>();
  const logQuery = rpcQuery("botTeams/accountHistory", { botId, service, cursor });
  const log = useScreenQuery(logQuery, { enabled: history });
  useSpaceChanges("runs", () => refreshRpcQueriesAfterInFlight("botTeams/accountHistory"), history);
  const save = useSave<WorkspaceChange>({
    save: (input, send) => send("botTeams/changeAccount", credentials.withConnection(input)),
    stale: [rpcQuery("botTeams/accounts").queryKey, logQuery.queryKey.slice(0, -1)],
    onFailed: (e) => Alert.alert(errorText(e, t`Could not update access`)),
  });
  const change = (disconnect = false) => {
    const submit = () => save.run({ botId, version, service, access: disconnect ? null : access });
    if (!account?.access) return submit();
    Alert.alert(disconnect ? t`Disconnect this bot?` : t`Replace this token?`, undefined, [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Confirm`, style: "destructive", onPress: submit },
    ]);
  };
  const busy = !connected || save.pending;
  return (
    <>
      <SettingsGroup
        label={
          [account?.destination?.login, version ? `v${version}` : ""].filter(Boolean).join(" · ") ||
          undefined
        }
      >
        <MenuPicker
          label={t`Access`}
          value={access}
          choices={accessChoices().map((o) => ({ key: o.value, label: o.label }))}
          disabled={busy || !active}
          onChange={(value) => choose(value === "edit" ? "edit" : "read")}
        />
        {remote && active ? (
          <>
            <SettingsInputRow
              accessibilityLabel={t`Server URL`}
              placeholder="https://…"
              autoCapitalize="none"
              autoCorrect={false}
              inputMode="url"
              value={credentials.server}
              editable={!busy}
              onChangeText={credentials.setServer}
            />
            <SettingsInputRow
              accessibilityLabel={t`Repository`}
              placeholder={t`Owner/repository`}
              autoCapitalize="none"
              autoCorrect={false}
              value={credentials.project}
              editable={!busy}
              onChangeText={credentials.setProject}
            />
            <SettingsInputRow
              accessibilityLabel={t`Access token`}
              placeholder={t`Access token`}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              secureTextEntry
              value={credentials.token}
              editable={!busy}
              onChangeText={credentials.setToken}
            />
          </>
        ) : null}
        {active ? (
          <SettingsRow
            prominent
            disabled={busy || !credentials.valid}
            onPress={() => change()}
            title={account?.access ? t`Replace token` : t`Connect`}
          />
        ) : null}
        {account?.access ? (
          <SettingsRow
            destructive
            disabled={busy}
            onPress={() => change(true)}
            title={t`Disconnect`}
          />
        ) : null}
      </SettingsGroup>
      {version ? (
        <SettingsGroup>
          <SettingsRow title={t`History`} onPress={() => show(!history)} />
          {history ? (
            <>
              {log.error ? <SettingsRow title={errorText(log.error, t`Try again.`)} /> : null}
              {log.data?.entries.map((entry) => {
                const label = workspaceEventLabel(entry);
                return (
                  <Fragment key={entry.id}>
                    <SettingsRow title={label.title} detail={label.detail} />
                    {entry.target &&
                    ["create", "read", "edit", "comment", "restore"].includes(entry.action) ? (
                      <SettingsRow title={t`Open page`} onPress={() => openPage(entry.target!)} />
                    ) : null}
                    {entry.executionId && entry.stepId ? (
                      <SettingsRow
                        title={t`Open request`}
                        onPress={() => {
                          close();
                          router.push({
                            pathname: "/bot-teams/request",
                            params: { id: entry.executionId!, step: entry.stepId! },
                          });
                        }}
                      />
                    ) : null}
                  </Fragment>
                );
              })}
              {log.data?.next ? (
                <SettingsRow title={t`Older`} onPress={() => older(log.data?.next)} />
              ) : null}
              {cursor ? <SettingsRow title={t`Latest`} onPress={() => older(undefined)} /> : null}
            </>
          ) : null}
        </SettingsGroup>
      ) : null}
    </>
  );
}
