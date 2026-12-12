import { useLingui } from "@lingui/react/macro";
import type { BotTeam, ListedBot, TemplateRecord } from "@rakazo/contracts";
import { TEAM_NAME_LIMIT } from "@rakazo/contracts";
import { instantiateTeam, newClientId, teamTemplate } from "@rakazo/core";
import { teamFlowChoices, teamTemplateLabels } from "@rakazo/i18n/activity";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  OptionSelect,
  SectionHeading,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

export function TeamTemplateDialog({
  team,
  bots,
  templates,
  offline,
  close,
}: {
  team?: BotTeam;
  bots: ListedBot[];
  templates: TemplateRecord[];
  offline: boolean;
  close: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [nonce] = useState(newClientId);
  const [name, setName] = useState("");
  const [id, select] = useState(templates[0]?.id);
  const [botIds, assign] = useState<string[]>([]);
  const [version, setVersion] = useState<number>();
  const workflow = useQuery(
    queries.botTeams.workflow.queryOptions({
      input: { teamId: team?.id ?? "", version },
      enabled: !!team,
    }),
  );
  const template = team
    ? teamTemplate(team.definition, version ? workflow.data?.published : undefined)
    : templates.find((r) => r.id === id)?.template;
  const labels = template && teamTemplateLabels(template);
  const save = useSave<void, unknown>({
    save: (_, rpc) =>
      team
        ? rpc.botTeams.saveTemplate({
            id: team.id,
            version: team.version,
            workflowVersion: version,
            clientNonce: nonce,
            name,
          })
        : rpc.botTeams.fromTemplate({ templateId: id!, name, botIds, clientNonce: nonce }),
    stale: [queries.botTeams.templates.key(), queries.botTeams.list.key()],
    onSaved: close,
    failed: t`Could not save`,
    closesScreen: true,
  });
  const disabled = offline || save.pending;
  const ready =
    template &&
    name.trim() &&
    (team ? !version || workflow.data?.published : instantiateTeam(template, name, botIds));
  const title = team ? t`Save as template` : t`Use template`;
  const nameLabel = team ? t`Template name` : t`Team name`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.pending) close();
      }}
    >
      <DialogContent size="md" className="gap-4 p-6">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-1">
          {team ? (
            workflow.data?.versions.length ? (
              <OptionSelect
                aria-label={t`Workflow`}
                value={version?.toString() ?? "auto"}
                options={teamFlowChoices(workflow.data.versions)}
                onValueChange={(v) => setVersion(v === "auto" ? undefined : Number(v))}
                disabled={disabled}
              />
            ) : null
          ) : (
            <OptionSelect
              aria-label={t`Template`}
              value={id ?? null}
              options={templates.map((r) => ({ value: r.id, label: r.name }))}
              onValueChange={(value) => {
                select(value);
                assign([]);
              }}
              disabled={disabled}
            />
          )}
          <Input
            autoFocus
            aria-label={nameLabel}
            placeholder={nameLabel}
            value={name}
            maxLength={TEAM_NAME_LIMIT}
            onChange={(e) => setName(e.target.value)}
            disabled={disabled}
          />
          {workflow.error ? <Notice tone="error">{errorText(workflow.error)}</Notice> : null}
          {labels ? (
            <div className="grid gap-3">
              <SectionHeading>{team ? t`Shared with this space` : t`Roles`}</SectionHeading>
              {labels.roles.map(({ label, manager }, i) => (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  key={label}
                >
                  <span className="break-words min-w-0">
                    {label}
                    {manager ? <span className="text-muted-foreground"> ↑ {manager}</span> : null}
                  </span>
                  {team ? null : (
                    <OptionSelect
                      aria-label={label}
                      placeholder={t`Choose a bot`}
                      className="w-auto"
                      value={botIds[i] || null}
                      disabled={disabled}
                      options={bots
                        .filter((b) => botIds[i] === b.id || !botIds.includes(b.id))
                        .map((b) => ({ label: b.name, value: b.id }))}
                      onValueChange={(value) =>
                        assign(labels.roles.map((_, j) => (i === j ? value : (botIds[j] ?? ""))))
                      }
                    />
                  )}
                </div>
              ))}
              {labels.peers.map((pair) => (
                <div key={pair} className="text-sm text-muted-foreground break-words">
                  {pair}
                </div>
              ))}
              {labels.steps.length ? <SectionHeading>{t`Workflow draft`}</SectionHeading> : null}
              {labels.steps.map((step) => (
                <div key={step.key} className="break-words text-sm">
                  {step.label}
                  {step.detail ? <p className="text-muted-foreground">{step.detail}</p> : null}
                </div>
              ))}
            </div>
          ) : (
            <Notice tone="warning">{t`Check the workflow roles.`}</Notice>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close} disabled={save.pending}>{t`Cancel`}</Button>
          <Button disabled={disabled || !ready} onClick={() => save.run()}>
            {team ? t`Save` : t`Create`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
