import { useLingui } from "@lingui/react/macro";
import type { BotTeam, TeamRoutine, TeamScheduleEdit } from "@rakazo/contracts";
import { teamRoutineLabel } from "@rakazo/i18n/activity";
import { Button, Checkbox, Disclosure, Label, OptionSelect, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

type Props = { team: BotTeam; version: number; disabled: boolean };
export function TeamSchedules(props: Props) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [id, select] = useState("");
  const list = useQuery(
    queries.botTeams.schedules.queryOptions({ input: { teamId: props.team.id } }),
  );
  const selected = list.data?.find((r) => r.id === id) ?? list.data?.[0];
  const routine = list.data ?? [];
  return (
    <Disclosure summary={t`Routines`} summaryClassName="text-body-sm text-muted-foreground">
      {list.error ? (
        <Notice tone="error">{errorText(list.error)}</Notice>
      ) : selected ? (
        <div className="grid gap-2 pt-2">
          {routine.length > 1 ? (
            <OptionSelect
              aria-label={t`Routine`}
              value={selected.id}
              options={routine.map((r) => ({ value: r.id, label: r.name }))}
              onValueChange={select}
            />
          ) : (
            <span className="text-body">{selected.name}</span>
          )}
          <Schedule key={selected.id + selected.updatedAt} {...props} routine={selected} />
        </div>
      ) : list.data ? (
        <p className="text-muted-foreground text-body-sm">{t`Create a schedule or change event for the lead first.`}</p>
      ) : null}
    </Disclosure>
  );
}
function Schedule({ team, version, disabled, routine }: Props & { routine: TeamRoutine }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const current = routine.schedule;
  const [parallel, setParallel] = useState(current?.parallel ?? false);
  const save = useSave<TeamScheduleEdit, { saved: boolean }>({
    save: (input, rpc) => rpc.botTeams.schedule(input),
    stale: [queries.botTeams.schedules.key()],
    onFailed: (error) => toast.error(errorText(error)),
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
      <span className="break-words text-muted-foreground text-body-sm">
        {teamRoutineLabel(routine, team.version)}
      </span>
      <Label>
        <Checkbox disabled={busy} checked={parallel} onCheckedChange={setParallel} />
        {t`Allow overlapping requests`}
      </Label>
      <div className="flex flex-wrap gap-2">
        {!linked ? (
          <Button
            disabled={busy}
            variant="outline"
            size="sm"
            type="button"
            onClick={() => change(true)}
          >{t`Link workflow v${version}`}</Button>
        ) : null}
        {current ? (
          <Button
            disabled={busy}
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => change(false)}
          >{t`Unlink workflow`}</Button>
        ) : null}
      </div>
    </>
  );
}
