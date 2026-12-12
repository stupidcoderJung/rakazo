import { useLingui } from "@lingui/react/macro";
import type { BotTeam, BotTeamDefinition, ListedBot } from "@rakazo/contracts";
import { BotTeamDefinitionSchema, TEAM_NAME_LIMIT, TEAM_ROLE_LIMIT } from "@rakazo/contracts";
import {
  allowTeam,
  changeTeamManager,
  hasPeerLink,
  newClientId,
  newTeamDefinition,
  setPeerLink,
  setTeamLead,
  setTeammate,
  setTeamRole,
  teamManagers,
} from "@rakazo/core";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { TeamAccounts } from "../../components/bots/team-accounts";
import { TeamRequests } from "../../components/bots/team-requests";
import { TemplateSheet } from "../../components/bots/team-template";
import { WikiSheet } from "../../components/bots/team-wiki";
import { FormModalSheet } from "../../components/native/form-modal-sheet";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../../components/settings/settings-group";
import { SettingsScreen } from "../../components/settings/settings-screen";
import { EmptyState } from "../../components/ui/empty-state";
import { LoadFailure } from "../../components/ui/load-failure";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import { MenuPicker } from "../../components/ui/menu-picker";
import { selectedSpaceId } from "../../lib/api/api";
import { useSpaceChanges } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { refreshRpcQueries, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { useBackToSettings } from "../../lib/settings/back-to-settings";

export default function BotTeamsScreen() {
  useBackToSettings();
  return <TeamList key={selectedSpaceId()} />;
}

function TeamList() {
  const { t } = useLingui();
  const active = useIsFocused();
  const teams = useScreenQuery(rpcQuery("botTeams/list"));
  const roster = useScreenQuery(rpcQuery("bots/list"));
  const [wiki, setWiki] = useState<string>();
  const [editing, setEditing] = useState<BotTeam | "new" | null>(null);
  const { teamId } = useLocalSearchParams<{ teamId?: string }>();
  const [view, setView] = useState<string | undefined>(teamId);
  const viewed = teams.data?.find((team) => team.id === view);
  const [archived, setArchived] = useState(false);
  useSpaceChanges("botTeams", () => refreshRpcQueries("botTeams/list"), active);
  useSpaceChanges("runs", () => refreshRpcQueries("botTeams/list"), active);
  const bots = roster.data ?? [];
  const visible = (teams.data ?? []).filter((team) => team.archived === archived);
  if (teams.error || roster.error)
    return (
      <LoadFailure
        message={errorText(teams.error ?? roster.error, t`Could not load teams.`)}
        onRetry={() => {
          void teams.refetch();
          void roster.refetch();
        }}
      />
    );
  if (!teams.data || !roster.data) return <LoadingIndicator />;
  return (
    <SettingsScreen>
      <SettingsGroup>
        {!archived ? (
          <SettingsRow title={t`Wiki`} chevron="right" onPress={() => setWiki("")} />
        ) : null}
        {!archived ? <TeamAccounts bots={bots} openPage={setWiki} /> : null}
        {!archived && bots.length >= 2 ? (
          <SettingsRow title={t`New team`} prominent onPress={() => setEditing("new")} />
        ) : null}
        {teams.data.some((team) => team.archived) || archived ? (
          <MenuPicker
            label={t`Show teams`}
            value={archived ? "archived" : "active"}
            choices={[
              { key: "active", label: t`Active` },
              { key: "archived", label: t`Archived` },
            ]}
            onChange={(key) => setArchived(key === "archived")}
          />
        ) : null}
      </SettingsGroup>
      {visible.length ? (
        <SettingsGroup>
          {visible.map((team) => {
            const lead = bots.find((b) => b.id === team.definition.members[0]?.botId);
            return (
              <SettingsRow
                key={team.id}
                title={team.definition.name}
                detail={lead ? t`${lead.name} leads` : t`Lead unavailable`}
                value={
                  team.activity === "waiting"
                    ? t`Needs input`
                    : team.activity === "working"
                      ? t`Running`
                      : undefined
                }
                chevron="right"
                onPress={() => setView(team.id)}
              />
            );
          })}
        </SettingsGroup>
      ) : (
        <EmptyState
          title={
            archived
              ? t`No archived teams`
              : bots.length < 2
                ? t`Create at least two bots in Chats`
                : t`No bot teams yet`
          }
        />
      )}
      {wiki !== undefined ? <WikiSheet pageId={wiki} close={() => setWiki(undefined)} /> : null}
      {viewed ? (
        <TeamRequests
          key={viewed.id}
          team={viewed}
          bots={bots}
          onClose={() => setView(undefined)}
          onEdit={() => {
            setView(undefined);
            setEditing(viewed);
          }}
        />
      ) : null}
      {editing ? (
        <TeamSheet
          team={editing === "new" ? undefined : editing}
          bots={bots}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </SettingsScreen>
  );
}

function TeamSheet({
  team,
  bots,
  onClose,
}: {
  team?: BotTeam;
  bots: ListedBot[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<BotTeamDefinition>(
    () => team?.definition ?? newTeamDefinition(),
  );
  const [nonce] = useState(newClientId);
  const [showManagers, setShowManagers] = useState(false);
  const others =
    useScreenQuery(rpcQuery("botTeams/list")).data?.filter(
      (t) => t.id !== team?.id && !t.archived,
    ) ?? [];
  const [showSources, setShowSources] = useState(false);
  const [showPeers, setShowPeers] = useState(false);
  const save = useSave({
    save: async (action: "archive" | "save" | "keep" | "stop", send) => {
      if (!team) return send("botTeams/create", { definition: draft, clientNonce: nonce });
      const revision = { id: team.id, version: team.version };
      return action !== "save"
        ? send("botTeams/archive", {
            ...revision,
            archived: !team.archived,
            stopMine: action === "archive" ? undefined : action === "stop",
          })
        : send("botTeams/update", { ...revision, definition: draft });
    },
    stale: [rpcQuery("botTeams/list").queryKey],
    onSaved: onClose,
    onFailed: (error) => Alert.alert(t`Could not save team`, errorText(error, t`Try again.`)),
  });
  const readOnly = team?.canEdit === false;
  const disabled = readOnly || save.pending;
  const byId = new Map(bots.map((b) => [b.id, b]));
  const missing = draft.members.filter((m) => !byId.has(m.botId));
  const lead = draft.members[0];
  const peers = draft.members.slice(1);
  const valid = BotTeamDefinitionSchema.safeParse(draft).success && !missing.length;
  const dirty = !team || JSON.stringify(team.definition) !== JSON.stringify(draft);
  const templates = useScreenQuery(rpcQuery("botTeams/templates"), { enabled: !team });
  useSpaceChanges("botTeams", () => refreshRpcQueries("botTeams/templates"), !team);
  const [template, showTemplate] = useState(false);
  if (template)
    return (
      <TemplateSheet team={team} templates={templates.data ?? []} bots={bots} close={onClose} />
    );
  const roleInput = (member: BotTeamDefinition["members"][number]) => {
    const name = byId.get(member.botId)?.name;
    if (!name || (readOnly && !member.role)) return null;
    return (
      <SettingsInputRow
        key={`${member.botId}-role`}
        accessibilityLabel={t`Role for ${name}`}
        placeholder={
          peers.some((m) => m.managerId === member.botId)
            ? t`Sublead role`
            : t`Role for ${name} (optional)`
        }
        value={member.role}
        maxLength={TEAM_ROLE_LIMIT}
        editable={!disabled}
        onChangeText={(value) => setDraft(setTeamRole(draft, member.botId, value))}
      />
    );
  };
  return (
    <FormModalSheet
      title={team?.definition.name ?? t`New team`}
      onClose={onClose}
      busy={save.pending}
      canConfirm={!disabled && valid && dirty}
      confirmLabel={team ? t`Save` : t`Create`}
      onConfirm={readOnly ? undefined : () => save.run("save")}
    >
      <SettingsGroup>
        {!disabled &&
        ((!team && templates.data?.length && !draft.name && !draft.members.length) ||
          (team && !dirty && !team.archived)) ? (
          <SettingsRow
            title={team ? t`Save as template` : t`Use template`}
            onPress={() => showTemplate(true)}
          />
        ) : null}
        {!readOnly ? (
          <SettingsInputRow
            accessibilityLabel={t`Team name`}
            placeholder={t`Team name`}
            value={draft.name}
            maxLength={TEAM_NAME_LIMIT}
            onChangeText={(name) => setDraft({ ...draft, name })}
            editable={!disabled}
          />
        ) : null}
        {missing.length ? (
          <SettingsRow
            title={readOnly ? t`Some bots are unavailable.` : t`Remove unavailable bots`}
            disabled={disabled}
            onPress={() =>
              setDraft(missing.reduce((next, m) => setTeammate(next, m.botId, false), draft))
            }
          />
        ) : null}
        <MenuPicker
          label={t`Lead bot`}
          disabled={disabled}
          choices={bots.map((b) => ({ key: b.id, label: b.name }))}
          placeholder={t`Choose a bot`}
          value={lead && byId.has(lead.botId) ? lead.botId : ""}
          onChange={(id) => setDraft(setTeamLead(draft, id))}
        />
        {lead ? roleInput(lead) : null}
      </SettingsGroup>
      <SettingsGroup label={t`Teammates`}>
        {bots
          .filter((b) => b.id !== lead?.botId)
          .flatMap((bot) => {
            const member = peers.find((m) => m.botId === bot.id);
            if (readOnly && !member) return [];
            return [
              <SettingsSwitch
                key={bot.id}
                disabled={disabled || !lead}
                label={bot.name}
                value={!!member}
                onChange={(on) => setDraft(setTeammate(draft, bot.id, on))}
              />,
              member ? roleInput(member) : null,
            ];
          })}
      </SettingsGroup>
      {others.length ? (
        <SettingsGroup>
          <SettingsRow
            title={t`Accept requests from`}
            chevron={showSources ? "down" : "right"}
            onPress={() => setShowSources(!showSources)}
          />
          {showSources
            ? others.map((p) => (
                <SettingsSwitch
                  key={p.id}
                  label={p.definition.name}
                  value={draft.acceptFrom?.includes(p.id) ?? false}
                  disabled={disabled}
                  onChange={(on) => setDraft(allowTeam(draft, p.id, on))}
                />
              ))
            : null}
        </SettingsGroup>
      ) : null}
      {peers.length >= 2 && !missing.length ? (
        <SettingsGroup>
          <SettingsRow
            title={t`Reporting lines`}
            chevron={showManagers ? "down" : "right"}
            onPress={() => setShowManagers(!showManagers)}
          />
          {showManagers
            ? peers.map((m) => {
                const name = byId.get(m.botId)!.name;
                const choices = teamManagers(draft, m.botId).map((p) => ({
                  key: p.botId,
                  label: byId.get(p.botId)!.name,
                }));
                return (
                  <MenuPicker
                    key={m.botId}
                    label={t`Manager for ${name}`}
                    disabled={disabled}
                    choices={choices}
                    value={m.managerId ?? lead?.botId ?? ""}
                    onChange={(id) => setDraft(changeTeamManager(draft, m.botId, id))}
                  />
                );
              })
            : null}
          {peers.some(
            (p) => p.managerId && !peers.find((m) => m.botId === p.managerId)?.role.trim(),
          ) ? (
            <SettingsRow title={t`Enter a role for each sublead.`} />
          ) : null}
          <SettingsRow
            title={t`Direct questions between teammates`}
            chevron={showPeers ? "down" : "right"}
            onPress={() => setShowPeers(!showPeers)}
          />
          {showPeers
            ? peers.flatMap(({ botId: a }, i) =>
                peers
                  .slice(i + 1)
                  .map(({ botId: b }) => (
                    <SettingsSwitch
                      key={JSON.stringify([a, b])}
                      label={`${byId.get(a)?.name} ↔ ${byId.get(b)?.name}`}
                      disabled={disabled}
                      value={hasPeerLink(draft, a, b)}
                      onChange={(on) => setDraft(setPeerLink(draft, a, b, on))}
                    />
                  )),
              )
            : null}
        </SettingsGroup>
      ) : null}
      {team?.canEdit ? (
        <SettingsGroup>
          <SettingsRow
            title={team.archived ? t`Restore` : t`Archive`}
            disabled={disabled || dirty}
            onPress={() =>
              team.activity && !team.archived
                ? Alert.alert(t`Archive and keep your requests running?`, undefined, [
                    { text: t`Keep running`, onPress: () => save.run("keep") },
                    {
                      text: t`Archive and stop mine`,
                      style: "destructive",
                      onPress: () => save.run("stop"),
                    },
                    { text: t`Cancel`, style: "cancel" },
                  ])
                : save.run("archive")
            }
          />
        </SettingsGroup>
      ) : null}
    </FormModalSheet>
  );
}
