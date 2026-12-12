import { useLingui } from "@lingui/react/macro";
import type { ListedBot, WorkspaceAccount, WorkspaceChange } from "@rakazo/contracts";
import { accessChoices, workspaceBotOptions, workspaceEventLabel } from "@rakazo/i18n/activity";
import { router } from "expo-router";
import { Fragment, useState } from "react";
import { Alert } from "react-native";
import { useSpaceChanges, useSpaceConnected } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { refreshRpcQueriesAfterInFlight, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { FormModalSheet } from "../native/form-modal-sheet";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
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
  const [id, select] = useState("");
  const accounts = info.data?.accounts ?? [];
  const options = workspaceBotOptions(bots, accounts);
  if (!info.data?.canManage || !options.length) return null;
  const active = options.find((o) => o.value === id);
  const account = accounts.find((a) => a.botId === id && a.service === "wiki");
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
          </SettingsGroup>
          <AccountForm
            key={JSON.stringify([id, account?.version])}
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
  botId,
  account,
  active,
  close,
  openPage,
}: {
  botId: string;
  account?: WorkspaceAccount;
  active: boolean;
  close: () => void;
  openPage: (id: string) => void;
}) {
  const { t } = useLingui();
  const connected = useSpaceConnected();
  const service = "wiki";
  const version = account?.version ?? 0;
  const [access, choose] = useState(account?.access ?? "read");
  const [history, show] = useState(false);
  const [cursor, older] = useState<string>();
  const logQuery = rpcQuery("botTeams/accountHistory", { botId, service, cursor });
  const log = useScreenQuery(logQuery, { enabled: history });
  useSpaceChanges("runs", () => refreshRpcQueriesAfterInFlight("botTeams/accountHistory"), history);
  const save = useSave<WorkspaceChange>({
    save: (input, send) => send("botTeams/changeAccount", input),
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
      <SettingsGroup label={[t`Wiki`, version ? `v${version}` : ""].filter(Boolean).join(" · ")}>
        <MenuPicker
          label={t`Access`}
          value={access}
          choices={accessChoices().map((o) => ({ key: o.value, label: o.label }))}
          disabled={busy || !active}
          onChange={(value) => choose(value === "edit" ? "edit" : "read")}
        />
        {active ? (
          <SettingsRow
            prominent
            disabled={busy}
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
