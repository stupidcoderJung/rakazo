import { useLingui } from "@lingui/react/macro";
import type { BotTeam, TeamRoutine, TeamScheduleEdit } from "@rakazo/contracts";
import { teamRoutineLabel } from "@rakazo/i18n/activity";
import { useState } from "react";
import { Alert } from "react-native";
import { useSpaceChanges } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { refreshRpcQueriesAfterInFlight, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { SettingsRow, SettingsSwitch } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

type Props = { team: BotTeam; version: number; disabled: boolean };
export function TeamSchedules(props: Props) {
  const { t } = useLingui();
  const [open, toggle] = useState(false);
  const [id, select] = useState("");
  const list = useScreenQuery(rpcQuery("botTeams/schedules", { teamId: props.team.id }), {
    enabled: open,
  });
  const refresh = () => refreshRpcQueriesAfterInFlight("botTeams/schedules");
  useSpaceChanges("botTeams", refresh, open);
  useSpaceChanges("routines", refresh, open);
  const rows = list.data ?? [];
  const selected = rows.find((r) => r.id === id) ?? rows[0];
  return (
    <>
      <SettingsRow
        title={t`Routines`}
        chevron={open ? "down" : "right"}
        onPress={() => toggle(!open)}
      />
      {open ? (
        list.error ? (
          <SettingsRow title={errorText(list.error, t`Try again.`)} />
        ) : selected ? (
          <>
            {rows.length > 1 ? (
              <MenuPicker
                label={t`Routine`}
                choices={rows.map((r) => ({ key: r.id, label: r.name }))}
                value={selected.id}
                onChange={select}
              />
            ) : null}
            <Schedule key={selected.id + selected.updatedAt} {...props} routine={selected} />
          </>
        ) : list.data ? (
          <SettingsRow title={t`Create a schedule or change event for the lead first.`} />
        ) : null
      ) : null}
    </>
  );
}
function Schedule({ team, version, disabled, routine }: Props & { routine: TeamRoutine }) {
  const { t } = useLingui();
  const current = routine.schedule;
  const [parallel, setParallel] = useState(current?.parallel ?? false);
  const save = useSave<TeamScheduleEdit, { saved: boolean }>({
    save: (input, send) => send("botTeams/schedule", input),
    stale: [rpcQuery("botTeams/schedules", { teamId: team.id }).queryKey],
    onFailed: (error) => Alert.alert(errorText(error, t`Try again.`)),
  });
  const change = (link: boolean) =>
    save.run({
      routineId: routine.id,
      updatedAt: routine.updatedAt,
      schedule: link
        ? { teamId: team.id, teamVersion: team.version, workflowVersion: version, parallel }
        : null,
    });
  const busy = disabled || save.pending;
  const linked =
    current?.workflowVersion === version &&
    current.teamVersion === team.version &&
    current.parallel === parallel;
  return (
    <>
      <SettingsRow title={routine.name} detail={teamRoutineLabel(routine, team.version)} />
      <SettingsSwitch
        label={t`Allow overlapping requests`}
        value={parallel}
        disabled={busy}
        onChange={setParallel}
      />
      {!linked ? (
        <SettingsRow
          title={t`Link workflow v${version}`}
          disabled={busy}
          onPress={() => change(true)}
        />
      ) : null}
      {current ? (
        <SettingsRow title={t`Unlink workflow`} disabled={busy} onPress={() => change(false)} />
      ) : null}
    </>
  );
}
