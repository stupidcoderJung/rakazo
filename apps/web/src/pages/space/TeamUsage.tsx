import { useLingui } from "@lingui/react/macro";
import type { TeamExecution, TeamUsage } from "@rakazo/contracts";
import { newClientId, teamBudgetCents } from "@rakazo/core";
import { teamUsageRows } from "@rakazo/i18n/activity";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure,
  Field,
  FieldError,
  FieldLabel,
  Input,
} from "@rakazo/ui-web";
import { ChartNoAxesColumn } from "lucide-react";
import { useId, useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";

export function BudgetInput({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  const fieldId = useId();
  const invalid = teamBudgetCents(value) === undefined;
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={fieldId}>{t`Limit in USD`}</FieldLabel>
      <Input
        id={fieldId}
        inputMode="decimal"
        aria-invalid={invalid}
        value={value}
        disabled={disabled}
        placeholder={t`No limit`}
        onChange={(e) => onChange(e.target.value)}
      />
      {invalid ? (
        <FieldError>{t`Enter a positive amount with up to two decimal places.`}</FieldError>
      ) : null}
    </Field>
  );
}

function UsageRows({ usage, run }: { usage: TeamUsage; run?: TeamExecution }) {
  const { i18n } = useLingui();
  return (
    <dl className="grid gap-2 py-2 text-body-sm">
      {teamUsageRows(usage, i18n.locale, run).map(({ label, value }) => (
        <div key={label} className="flex items-baseline justify-between gap-2">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function StepUsage({ usage }: { usage: TeamUsage }) {
  const { t } = useLingui();
  return (
    <Disclosure summary={t`Model usage`} summaryClassName="text-body-sm text-muted-foreground">
      <UsageRows usage={usage} />
    </Disclosure>
  );
}

export function TeamUsageButton({ run, offline }: { run: TeamExecution; offline: boolean }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [open, setOpen] = useState(false);
  const initial = run.budgetCents === null ? "" : String(run.budgetCents / 100);
  const [value, setValue] = useState(initial);
  const [clientNonce] = useState(newClientId);
  const amount = teamBudgetCents(value);
  const save = useSave<number | null>({
    save: (budgetCents, rpc) =>
      rpc.botTeams.decide({
        id: run.id,
        revision: run.revision,
        clientNonce,
        operation: { action: "budget", budgetCents },
      }),
    stale: [queries.botTeams.execution.key()],
    failed: t`Could not update budget`,
    onSaved: () => setOpen(false),
  });
  const editable = run.canStop && run.limitReason !== "calls" && run.limitReason !== "time";
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t`Model usage`}
        title={t`Model usage`}
        onClick={() => {
          setValue(initial);
          setOpen(true);
        }}
      >
        <ChartNoAxesColumn />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-3 p-6">
          <DialogHeader>
            <DialogTitle>{t`Model usage`}</DialogTitle>
          </DialogHeader>
          <UsageRows usage={run.usage} run={run} />
          {editable || initial ? (
            <BudgetInput value={value} disabled={save.pending || !editable} onChange={setValue} />
          ) : null}
          {editable && amount !== run.budgetCents ? (
            <DialogFooter>
              <Button
                disabled={offline || save.pending || amount === undefined}
                onClick={() => {
                  if (amount !== undefined) save.run(amount);
                }}
              >
                {amount === null ? t`Remove limit` : t`Save limit`}
              </Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
