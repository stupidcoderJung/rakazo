import { useLingui } from "@lingui/react/macro";
import type { BotTeam, ListedBot, TemplateRecord } from "@rakazo/contracts";
import { TEAM_NAME_LIMIT } from "@rakazo/contracts";
import { instantiateTeam, newClientId, teamTemplate } from "@rakazo/core";
import { teamFlowChoices, teamTemplateLabels } from "@rakazo/i18n/activity";

import { useState } from "react";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { FormModalSheet } from "../native/form-modal-sheet";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";

export function TemplateSheet({
  team,
  bots,
  templates,
  close,
}: {
  team?: BotTeam;
  bots: ListedBot[];
  templates: TemplateRecord[];
  close: () => void;
}) {
  const { t } = useLingui();

  const [nonce] = useState(newClientId);
  const [name, setName] = useState("");
  const [id, select] = useState(templates[0]?.id);
  const [botIds, assign] = useState<string[]>([]);
  const [version, setVersion] = useState<number>();

  const workflow = useScreenQuery(
    rpcQuery("botTeams/workflow", { teamId: team?.id ?? "", version }),
    { enabled: !!team },
  );
  const template = team
    ? teamTemplate(team.definition, version ? workflow.data?.published : undefined)
    : templates.find((r) => r.id === id)?.template;
  const labels = template && teamTemplateLabels(template);

  const save = useSave<void, unknown>({
    save: (_, send) =>
      team
        ? send("botTeams/saveTemplate", {
            id: team.id,
            version: team.version,
            workflowVersion: version,
            clientNonce: nonce,
            name,
          })
        : send("botTeams/fromTemplate", { templateId: id!, name, botIds, clientNonce: nonce }),
    stale: [rpcQuery("botTeams/templates").queryKey, rpcQuery("botTeams/list").queryKey],
    onSaved: close,
    onFailed: (e) => Alert.alert(errorText(e, t`Could not save`)),
  });
  const disabled = save.pending;
  const ready =
    template &&
    name.trim() &&
    (team ? !version || workflow.data?.published : instantiateTeam(template, name, botIds));
  const title = team ? t`Save as template` : t`Use template`;
  const nameLabel = team ? t`Template name` : t`Team name`;

  return (
    <FormModalSheet
      title={title}
      onClose={close}
      busy={disabled}
      canConfirm={!!ready && !disabled}
      confirmLabel={team ? t`Save` : t`Create`}
      onConfirm={() => save.run()}
    >
      <SettingsGroup>
        {team ? (
          workflow.data?.versions.length ? (
            <MenuPicker
              label={t`Workflow`}
              value={version?.toString() ?? "auto"}
              choices={teamFlowChoices(workflow.data.versions).map((o) => ({
                key: o.value,
                label: o.label,
              }))}
              onChange={(v) => setVersion(v === "auto" ? undefined : Number(v))}
              disabled={disabled}
            />
          ) : null
        ) : (
          <MenuPicker
            label={t`Template`}
            value={id ?? ""}
            disabled={disabled}
            choices={templates.map((r) => ({ key: r.id, label: r.name }))}
            onChange={(value) => {
              select(value);
              assign([]);
            }}
          />
        )}
        <SettingsInputRow
          accessibilityLabel={nameLabel}
          placeholder={nameLabel}
          maxLength={TEAM_NAME_LIMIT}
          value={name}
          onChangeText={setName}
          editable={!disabled}
        />
        {workflow.error ? <SettingsRow title={errorText(workflow.error, t`Try again.`)} /> : null}
      </SettingsGroup>
      <SettingsGroup label={team ? t`Shared with this space` : t`Roles`}>
        {labels ? (
          labels.roles.map(({ label, manager }, i) =>
            team ? (
              <SettingsRow
                key={label}
                title={label}
                detail={manager ? `↑ ${manager}` : undefined}
              />
            ) : (
              <MenuPicker
                key={label}
                label={manager ? [label, manager].join(" ↑ ") : label}
                placeholder={t`Choose a bot`}
                value={botIds[i] ?? ""}
                disabled={disabled}
                choices={bots
                  .filter((b) => botIds[i] === b.id || !botIds.includes(b.id))
                  .map((b) => ({ label: b.name, key: b.id }))}
                onChange={(value) =>
                  assign(labels.roles.map((_, j) => (i === j ? value : (botIds[j] ?? ""))))
                }
              />
            ),
          )
        ) : (
          <SettingsRow title={t`Check the workflow roles.`} />
        )}
        {labels?.peers.map((pair) => (
          <SettingsRow key={pair} title={pair} />
        ))}
      </SettingsGroup>
      {labels?.steps.length ? (
        <SettingsGroup label={t`Workflow draft`}>
          {labels.steps.map((step) => (
            <SettingsRow key={step.key} title={step.label} detail={step.detail} />
          ))}
        </SettingsGroup>
      ) : null}
    </FormModalSheet>
  );
}
