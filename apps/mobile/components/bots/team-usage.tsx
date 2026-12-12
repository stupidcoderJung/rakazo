import { useLingui } from "@lingui/react/macro";
import type { TeamExecution, TeamUsage } from "@rakazo/contracts";
import { newClientId, teamBudgetCents } from "@rakazo/core";
import { teamUsageRows } from "@rakazo/i18n/activity";
import { useState } from "react";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { rpcQuery, useSave } from "../../lib/query/query";
import { SettingsInputRow, SettingsRow } from "../settings/settings-group";

export function TeamBudgetInput({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  return (
    <>
      <SettingsInputRow
        accessibilityLabel={t`Limit in USD`}
        placeholder={t`Limit in USD`}
        value={value}
        editable={!disabled}
        keyboardType="decimal-pad"
        onChangeText={onChange}
      />
      {teamBudgetCents(value) === undefined ? (
        <SettingsRow title={t`Enter a positive amount with up to two decimal places.`} />
      ) : null}
    </>
  );
}

function Limit({ run, connected }: { run: TeamExecution; connected: boolean }) {
  const { t } = useLingui();
  const [clientNonce] = useState(newClientId);
  const [value, setValue] = useState(run.budgetCents === null ? "" : String(run.budgetCents / 100));
  const amount = teamBudgetCents(value);
  const save = useSave<number | null>({
    save: (budgetCents, send) =>
      send("botTeams/decide", {
        id: run.id,
        revision: run.revision,
        clientNonce,
        operation: { action: "budget", budgetCents },
      }),
    onFailed: (error) => Alert.alert(errorText(error, t`Could not update budget`)),
    stale: [rpcQuery("botTeams/execution", { id: run.id }).queryKey],
  });
  const editable = run.canStop && run.limitReason !== "calls" && run.limitReason !== "time";
  return (
    <>
      {editable || value ? (
        <TeamBudgetInput value={value} disabled={!editable || save.pending} onChange={setValue} />
      ) : null}
      {editable && amount !== run.budgetCents ? (
        <SettingsRow
          title={amount === null ? t`Remove limit` : t`Save limit`}
          disabled={!connected || save.pending || amount === undefined}
          onPress={() => {
            if (amount !== undefined) save.run(amount);
          }}
        />
      ) : null}
    </>
  );
}

export function UsageDetails({
  usage,
  run,
  connected,
}: {
  usage: TeamUsage;
  run?: TeamExecution;
  connected: boolean;
}) {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsRow
        title={t`Model usage`}
        chevron={open ? "down" : "right"}
        onPress={() => setOpen(!open)}
      />
      {open ? (
        <>
          {teamUsageRows(usage, i18n.locale, run).map(({ label, value }) => (
            <SettingsRow key={label} title={label} value={value} />
          ))}
          {run ? <Limit run={run} connected={connected} /> : null}
        </>
      ) : null}
    </>
  );
}
