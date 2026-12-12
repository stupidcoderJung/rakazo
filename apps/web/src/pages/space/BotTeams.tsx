import { Trans, useLingui } from "@lingui/react/macro";
import type { BotTeam, BotTeamDefinition, ListedBot } from "@rakazo/contracts";
import { BotTeamDefinitionSchema, TEAM_NAME_LIMIT, TEAM_ROLE_LIMIT } from "@rakazo/contracts";
import {
  allowTeam,
  changeTeamManager,
  followStream,
  hasPeerLink,
  newClientId,
  newTeamDefinition,
  setPeerLink,
  setTeamLead,
  setTeammate,
  setTeamRole,
  teamManagers,
} from "@rakazo/core";
import {
  Button,
  buttonVariants,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure,
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldLabel,
  Input,
  Label,
  OptionSelect,
  SectionHeading,
  Spinner,
  Switch,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId } from "../../lib/query/rpc";
import { spaceChanged } from "../../lib/query/space-changes";
import { errorText } from "../../lib/query/user-error";
import { useEventListener } from "../../lib/use-event-listener";
import { useAppRail } from "../shell/app-rail";
import { TeamAccounts } from "./TeamAccounts";
import { TeamTemplateDialog } from "./TeamTemplate";
import { TeamWiki } from "./TeamWiki";
import { TeamExecutionView, TeamWorkspace } from "./TeamWorkspace";

export function BotTeamsPage() {
  return <TeamList key={selectedSpaceId()} />;
}

function TeamList() {
  const { t } = useLingui();
  const rail = useAppRail();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const { requestId } = useParams();
  const navigate = useNavigate();
  const teams = useQuery(queries.botTeams.list.queryOptions({ enabled: !requestId }));
  const bots = useQuery(queries.bots.list.queryOptions());
  const [archived, setArchived] = useState(false);
  const [params, setParams] = useSearchParams();
  const selected = teams.data?.find((team) => team.id === params.get("team"));
  const [editing, setEditing] = useState<BotTeam | "new" | null>(null);
  const [wiki, setWiki] = useState<string>();
  const [offline, setOffline] = useState(true);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEventListener(window, "online", () => setOnline(true));
  useEventListener(window, "offline", () => {
    setOffline(true);
    setOnline(false);
  });
  useEffect(() => {
    if (!online) return;
    let generation = 0;
    const disconnect = () => {
      generation++;
      setOffline(true);
    };
    disconnect();
    const close = followStream(
      (signal) => queries.notifications.subscribe.call(undefined, { signal }),
      (frame) => {
        if (frame.type === "roster") {
          const opening = ++generation;
          // Keep controls disabled until the authoritative reads from this connection finish.
          void Promise.all([
            spaceChanged("botTeams", queryClient),
            spaceChanged("runs", queryClient),
          ]).then(() => {
            if (generation === opening) setOffline(false);
          });
        } else if (frame.type === "botTeams" || frame.type === "runs")
          void spaceChanged(frame.type, queryClient);
      },
      undefined,
      disconnect,
    );
    return () => {
      generation++;
      close();
    };
  }, [queries, queryClient, online]);
  const activeBots = bots.data ?? [];
  if (requestId)
    return (
      <div className="mx-auto h-full max-w-5xl overflow-y-auto p-4">
        {desktopBridge() ? <WindowChrome /> : null}
        {offline ? <Notice tone="warning">{t`Reconnecting…`}</Notice> : null}
        <TeamExecutionView
          key={JSON.stringify([requestId, params.get("step")])}
          id={requestId}
          offline={offline}
          bots={activeBots}
          select={() => navigate(-1)}
        />
      </div>
    );
  const visible = teams.data?.filter((team) => team.archived === archived) ?? [];
  const hasArchive = teams.data?.some((team) => team.archived);
  const error = teams.error ?? bots.error;
  const create = (
    <Button disabled={offline} onClick={() => setEditing("new")}>
      <Plus />
      <Trans>New team</Trans>
    </Button>
  );
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      {wiki !== undefined ? (
        <TeamWiki offline={offline} pageId={wiki} close={() => setWiki(undefined)} />
      ) : null}
      <header className="app-drag flex items-center gap-2 border-b px-3 py-3 sm:px-4">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <Link
          to={selected ? "/app/bot-teams" : "/app"}
          aria-label={t`Back`}
          className={buttonVariants({
            variant: "ghost",
            size: "icon",
            className: `app-no-drag text-muted-foreground ${rail && !selected ? "md:hidden" : ""}`,
          })}
        >
          <ChevronLeft />
        </Link>
        <SectionHeading as="h2" variant="title" className="min-w-0 flex-1 truncate">
          {selected?.definition.name ?? t`Bot teams`}
        </SectionHeading>
        <div className="app-no-drag flex flex-wrap justify-end items-center gap-2">
          {!selected && !archived ? (
            <TeamAccounts bots={activeBots} offline={offline} openPage={setWiki} />
          ) : null}
          {!selected && !archived ? (
            <Button variant="ghost" onClick={() => setWiki("")}>{t`Wiki`}</Button>
          ) : null}
          {selected ? (
            <Button variant="outline" onClick={() => setEditing(selected)}>
              {selected.canEdit ? t`Edit team` : t`Members`}
            </Button>
          ) : hasArchive || archived ? (
            <OptionSelect
              aria-label={t`Show teams`}
              value={archived ? "archived" : "active"}
              options={[
                { value: "active", label: t`Active` },
                { value: "archived", label: t`Archived` },
              ]}
              onValueChange={(value) => setArchived(value === "archived")}
            />
          ) : null}
          {!selected && visible.length > 0 && activeBots.length >= 2 && !archived && !error
            ? create
            : null}
        </div>
      </header>
      <div
        className={`mx-auto flex w-full ${selected ? "max-w-5xl" : "max-w-2xl"} flex-1 flex-col overflow-y-auto p-4`}
      >
        {offline ? <Notice tone="warning">{t`Reconnecting…`}</Notice> : null}
        {error ? (
          <Notice tone="error">{errorText(error)}</Notice>
        ) : teams.isPending || bots.isPending ? (
          <Spinner className="m-auto" />
        ) : selected ? (
          <TeamWorkspace
            key={selected.id}
            team={selected}
            bots={activeBots}
            offline={offline}
            executionId={params.get("run")}
            select={(run) => setParams(run ? { team: selected.id, run } : { team: selected.id })}
          />
        ) : visible.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{archived ? t`No archived teams` : t`No bot teams yet`}</EmptyTitle>
            </EmptyHeader>
            {!archived ? (
              <EmptyContent>
                {activeBots.length < 2 ? (
                  <Link className={buttonVariants()} to="/app">
                    <Trans>Create at least two bots in Chats</Trans>
                  </Link>
                ) : (
                  create
                )}
              </EmptyContent>
            ) : null}
          </Empty>
        ) : (
          <ul className="divide-y">
            {visible.map((team) => {
              const lead = activeBots.find((b) => b.id === team.definition.members[0]?.botId);
              return (
                <li key={team.id}>
                  <Button
                    variant="ghost"
                    className="h-auto w-full justify-start py-3 text-start"
                    onClick={() => setParams({ team: team.id })}
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="truncate">{team.definition.name}</span>
                      <span className="truncate text-body-sm font-normal text-muted-foreground">
                        {lead ? t`${lead.name} leads` : t`Lead unavailable`}
                      </span>
                    </span>
                    {team.activity === "waiting"
                      ? t`Needs input`
                      : team.activity === "working"
                        ? t`Running`
                        : null}
                    <ChevronRight className="text-muted-foreground" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {editing && !error ? (
        <TeamEditor
          team={editing === "new" ? undefined : editing}
          bots={activeBots}
          offline={offline}
          onClose={() => setEditing(null)}
          onArchive={() => setParams({})}
        />
      ) : null}
    </div>
  );
}

function TeamEditor({
  onArchive,
  team,
  bots,
  onClose,
  offline,
}: {
  team?: BotTeam;
  onArchive: () => void;
  bots: ListedBot[];
  onClose: () => void;
  offline: boolean;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [draft, setDraft] = useState<BotTeamDefinition>(
    () => team?.definition ?? newTeamDefinition(),
  );
  const teams = useQuery(queries.botTeams.list.queryOptions());
  const otherTeams = teams.data?.filter((t) => t.id !== team?.id && !t.archived) ?? [];
  const [nonce] = useState(newClientId);
  const [choosing, setChoosing] = useState(false);
  const save = useSave({
    save: async (action: "save" | "archive" | "keep" | "stop", rpc) => {
      if (!team) return rpc.botTeams.create({ definition: draft, clientNonce: nonce });
      const revision = { id: team.id, version: team.version };
      return action !== "save"
        ? rpc.botTeams.archive({
            ...revision,
            archived: !team.archived,
            stopMine: action === "archive" ? undefined : action === "stop",
          })
        : rpc.botTeams.update({ ...revision, definition: draft });
    },
    stale: [queries.botTeams.list.key()],
    failed: t`Could not save team`,
    onSaved: (_, action) => {
      onClose();
      if (action !== "save") onArchive();
    },
    closesScreen: true,
  });
  const readOnly = team?.canEdit === false;
  const disabled = offline || save.pending || readOnly;
  const byId = new Map(bots.map((b) => [b.id, b]));
  const missing = draft.members.filter((m) => !byId.has(m.botId));
  const leadId = draft.members[0]?.botId;
  const peers = draft.members.slice(1);
  const valid = BotTeamDefinitionSchema.safeParse(draft).success && !missing.length;
  const dirty = !team || JSON.stringify(draft) !== JSON.stringify(team.definition);
  const [dragId, setDragId] = useState<string>();
  const templates = useQuery(queries.botTeams.templates.queryOptions({ enabled: !team }));
  const [template, showTemplate] = useState(false);
  if (template)
    return (
      <TeamTemplateDialog
        team={team}
        bots={bots}
        templates={templates.data ?? []}
        offline={offline}
        close={onClose}
      />
    );
  if (choosing)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !save.pending) setChoosing(false);
        }}
      >
        <DialogContent size="md" className="gap-4 p-6">
          <DialogHeader>
            <DialogTitle>{t`Archive and keep your requests running?`}</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={save.pending}
              onClick={() => setChoosing(false)}
            >{t`Cancel`}</Button>
            <Button
              variant="destructive"
              disabled={disabled}
              onClick={() => save.run("stop")}
            >{t`Archive and stop mine`}</Button>
            <Button disabled={disabled} onClick={() => save.run("keep")}>{t`Keep running`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.pending) onClose();
      }}
    >
      <DialogContent size="md" className="gap-4 p-6">
        <DialogHeader>
          <DialogTitle className="truncate pe-8">
            {team ? (readOnly ? team.definition.name : t`Edit team`) : t`New team`}
          </DialogTitle>
        </DialogHeader>
        <div className="-mx-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-1 py-1">
          {!disabled &&
          ((!team && templates.data?.length && !draft.name && !draft.members.length) ||
            (team && !dirty && !team.archived)) ? (
            <Button className="self-start" variant="outline" onClick={() => showTemplate(true)}>
              {team ? t`Save as template` : t`Use template`}
            </Button>
          ) : null}
          {readOnly ? null : (
            <Field>
              <FieldLabel htmlFor="team-name">
                <Trans>Team name</Trans>
              </FieldLabel>
              <Input
                id="team-name"
                autoFocus
                value={draft.name}
                maxLength={TEAM_NAME_LIMIT}
                disabled={disabled}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
          )}
          {missing.length ? <Notice tone="warning">{t`Some bots are unavailable.`}</Notice> : null}
          {missing.length && !disabled ? (
            <Button
              variant="secondary"
              onClick={() =>
                setDraft(missing.reduce((next, m) => setTeammate(next, m.botId, false), draft))
              }
            >
              <Trans>Remove unavailable bots</Trans>
            </Button>
          ) : null}
          <fieldset
            aria-label={t`Lead bot`}
            className="flex flex-col gap-2"
            onDragOver={(event) => {
              if (dragId && !disabled) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragId && !disabled) setDraft(setTeamLead(draft, dragId));
              setDragId(undefined);
            }}
          >
            <Field>
              <FieldLabel htmlFor="team-lead">
                <Trans>Lead bot</Trans>
              </FieldLabel>
              <OptionSelect
                id="team-lead"
                aria-label={t`Lead bot`}
                placeholder={t`Choose a bot`}
                disabled={disabled}
                value={leadId && byId.has(leadId) ? leadId : null}
                options={bots.map((b) => ({ value: b.id, label: b.name }))}
                onValueChange={(id) => setDraft(setTeamLead(draft, id))}
              />
            </Field>
            {leadId && byId.has(leadId) && (!readOnly || draft.members[0]?.role) ? (
              <Input
                aria-label={t`Lead role`}
                placeholder={t`Role (optional)`}
                disabled={disabled}
                value={draft.members[0]?.role ?? ""}
                maxLength={TEAM_ROLE_LIMIT}
                onChange={(e) => setDraft(setTeamRole(draft, leadId, e.target.value))}
              />
            ) : null}
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-body-sm font-medium">
              <Trans>Teammates</Trans>
            </legend>
            {bots
              .filter((b) => b.id !== leadId)
              .map((bot) => {
                const member = peers.find((m) => m.botId === bot.id);
                if (readOnly && !member) return null;
                return (
                  <fieldset
                    key={bot.id}
                    aria-label={bot.name}
                    draggable={!disabled}
                    onDragStart={() => setDragId(bot.id)}
                    onDragEnd={() => setDragId(undefined)}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <Label className="flex min-w-0 flex-1 items-center gap-2 text-body-sm">
                      <Checkbox
                        checked={!!member}
                        disabled={disabled || !leadId}
                        onCheckedChange={(checked) => setDraft(setTeammate(draft, bot.id, checked))}
                      />
                      <span className="truncate">{bot.name}</span>
                    </Label>
                    {member && (!readOnly || member.role) ? (
                      <Input
                        className="w-1/2"
                        aria-label={t`Role for ${bot.name}`}
                        placeholder={
                          peers.some((m) => m.managerId === bot.id)
                            ? t`Sublead role`
                            : t`Role (optional)`
                        }
                        disabled={disabled}
                        value={member.role}
                        maxLength={TEAM_ROLE_LIMIT}
                        onChange={(e) => setDraft(setTeamRole(draft, bot.id, e.target.value))}
                      />
                    ) : null}
                  </fieldset>
                );
              })}
          </fieldset>
          {peers.length >= 2 && !missing.length ? (
            <Disclosure summary={t`Reporting lines`} summaryClassName="text-body-sm font-medium">
              {peers.map((m) => {
                const name = byId.get(m.botId)!.name;
                const choices = teamManagers(draft, m.botId).map((p) => ({
                  value: p.botId,
                  label: byId.get(p.botId)!.name,
                }));
                return (
                  <div key={m.botId} className="flex min-w-0 items-center gap-2 pt-2">
                    <span className="min-w-0 flex-1 truncate text-body-sm">{name}</span>
                    <span aria-hidden className="text-muted-foreground">
                      →
                    </span>
                    <OptionSelect
                      className="w-1/2"
                      aria-label={t`Manager for ${name}`}
                      disabled={disabled}
                      value={m.managerId ?? leadId ?? null}
                      options={choices}
                      onValueChange={(id) => setDraft(changeTeamManager(draft, m.botId, id))}
                    />
                  </div>
                );
              })}
              {peers.some(
                (p) => p.managerId && !peers.find((m) => m.botId === p.managerId)?.role.trim(),
              ) ? (
                <Notice tone="error">{t`Enter a role for each sublead.`}</Notice>
              ) : null}
            </Disclosure>
          ) : null}
          {peers.length >= 2 && !missing.length ? (
            <Disclosure
              summary={t`Direct questions between teammates`}
              summaryClassName="text-body-sm font-medium"
            >
              {peers.flatMap(({ botId: a }, i) =>
                peers.slice(i + 1).map(({ botId: b }) => (
                  <Label
                    key={JSON.stringify([a, b])}
                    className="flex items-center justify-between gap-2 pt-2 text-body-sm"
                  >
                    {byId.get(a)?.name} ↔ {byId.get(b)?.name}
                    <Switch
                      checked={hasPeerLink(draft, a, b)}
                      disabled={disabled}
                      onCheckedChange={(on) => setDraft(setPeerLink(draft, a, b, on))}
                    />
                  </Label>
                )),
              )}
            </Disclosure>
          ) : null}
          {otherTeams.length ? (
            <Disclosure
              summary={t`Accept requests from`}
              summaryClassName="text-body-sm font-medium"
            >
              {otherTeams.map((other) => (
                <Label
                  key={other.id}
                  className="flex items-center justify-between gap-2 pt-2 text-body-sm"
                >
                  {other.definition.name}
                  <Switch
                    disabled={disabled}
                    checked={draft.acceptFrom?.includes(other.id) ?? false}
                    onCheckedChange={(on) => setDraft(allowTeam(draft, other.id, on))}
                  />
                </Label>
              ))}
            </Disclosure>
          ) : null}
        </div>
        {readOnly ? null : (
          <DialogFooter>
            {team ? (
              <Button
                className="me-auto"
                variant="secondary"
                disabled={disabled || dirty}
                onClick={() =>
                  team.activity && !team.archived ? setChoosing(true) : save.run("archive")
                }
              >
                {team.archived ? (
                  <>
                    <ArchiveRestore />
                    <Trans>Restore</Trans>
                  </>
                ) : (
                  <>
                    <Archive />
                    <Trans>Archive</Trans>
                  </>
                )}
              </Button>
            ) : null}
            <Button variant="ghost" disabled={save.pending} onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button disabled={disabled || !dirty || !valid} onClick={() => save.run("save")}>
              {team ? t`Save` : t`Create`}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
