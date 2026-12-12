import { Trans, useLingui } from "@lingui/react/macro";
import type { BotTeam, ListedBot, TeamExecution, TeamHistoryInput } from "@rakazo/contracts";
import {
  ATTACHMENT_MAX_COUNT,
  THREAD_MESSAGE_TEXT_MAX_LENGTH,
  TICKET_TITLE_MAX_LENGTH,
} from "@rakazo/contracts";
import {
  draftMaterials,
  inferAttachmentMimeType,
  newClientId,
  partnerChoices,
  selectedDraftFiles,
  selectPartner,
  teamBudgetCents,
  teamTicket,
} from "@rakazo/core";
import {
  formatRelativeTime,
  teamHistoryChoices,
  teamHoldLabel,
  teamStatusLabel,
  teamTicketChoices,
} from "@rakazo/i18n/activity";
import {
  BotAvatar,
  Button,
  Checkbox,
  Disclosure,
  Input,
  Label,
  OptionSelect,
  SectionHeading,
  Spinner,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, ChevronRight, Paperclip, Square, X } from "lucide-react";
import { useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Notice } from "../../components/Notice";
import { prepareImage } from "../../lib/composer/prepare-image";
import { uploadArtifactFile } from "../../lib/pages/artifact-open";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { useLab } from "../../lib/use-lab";
import { TeamActions } from "./TeamActions";
import { TeamFlow } from "./TeamFlow";
import { DraftSource, RequestHistory } from "./TeamHistory";
import { BudgetInput, TeamUsageButton } from "./TeamUsage";
import { WorkflowPicker } from "./TeamWorkflow";

type Props = {
  team: BotTeam;
  bots: ListedBot[];
  offline: boolean;
  executionId: string | null;
  select: (id: string | null) => void;
};
export function TeamWorkspace(props: Props) {
  const [draft, setDraft] = useState<TeamExecution>();
  const select = (id: string | null) => {
    setDraft(undefined);
    props.select(id);
  };
  return props.executionId ? (
    <TeamExecutionView
      key={props.executionId}
      {...props}
      select={select}
      id={props.executionId}
      onDraft={
        props.team.archived
          ? undefined
          : (request) => {
              setDraft(request);
              props.select(null);
            }
      }
    />
  ) : (
    <Requests
      {...props}
      select={select}
      draft={draft?.teamId === props.team.id ? draft : undefined}
      clear={() => setDraft(undefined)}
      key={draft?.id ?? props.team.id}
    />
  );
}

function Requests({
  team,
  bots,
  offline,
  select,
  draft,
  clear,
}: Props & { draft?: TeamExecution; clear: () => void }) {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const [before, setBefore] = useState<string>();
  const [text, setText] = useState(draft?.goal ?? "");
  const [filter, setFilter] = useState<Pick<TeamHistoryInput, "status" | "days">>({});
  const choices = teamHistoryChoices();
  const source = draft ? draftMaterials(draft, team.definition) : null;
  const [picked, setPicked] = useState<string[]>([]);
  const reusable = picked.filter((id) => source?.files.some((f) => f.id === id && f.available));
  const [nonce, setNonce] = useState(newClientId);
  const [ticketKey, setTicketKey] = useState("none");
  const [publicTitle, setPublicTitle] = useState("");
  const [version, setVersion] = useState<number>();
  const [partners, setPartners] = useState<Pick<BotTeam, "id" | "version">[]>([]);
  const teams = useQuery(queries.botTeams.list.queryOptions());
  const availablePartners = partnerChoices(team, teams.data);
  const [budget, setBudget] = useState("");
  const budgetCents = teamBudgetCents(budget);
  const board = useLab("board");
  const [ticketOpen, setTicketOpen] = useState(false);
  const available = useQuery({
    ...queries.tickets.list.queryOptions({ input: { forTeam: true } }),
    enabled: board && ticketOpen,
  });
  const ticket = teamTicket(board, ticketKey, publicTitle);
  const [files, setFiles] = useState<{ file: File; id: string }[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const history = useQuery(
    queries.botTeams.history.queryOptions({ input: { teamId: team.id, before, ...filter } }),
  );
  const lead = bots.find((b) => b.id === team.definition.members[0]?.botId);
  const spaceId = selectedSpaceId();
  const start = useSave({
    save: async (_, rpc) => {
      const botId = team.definition.members[0]!.botId;
      const artifactIds = await Promise.all(
        files.map(async ({ file, id }) => {
          const mimeType = inferAttachmentMimeType(file.name, file.type);
          if (!mimeType) throw new Error(t`Unsupported file type: ${file.name}`);
          const saved = await uploadArtifactFile(
            { botId },
            await prepareImage(file),
            { name: file.name, mimeType, clientNonce: `attachment:${botId}:${id}` },
            spaceId,
          );
          return saved.id;
        }),
      );
      return rpc.botTeams.start({
        id: team.id,
        version: team.version,
        clientNonce: nonce,
        text,
        artifactIds: [...reusable, ...artifactIds],
        sourceExecutionId: draft?.id,
        workflowVersion: version,
        partners: !version && partners.length ? partners : undefined,
        ticket: ticket ?? undefined,
        budgetCents,
      });
    },
    failed: t`Could not start request`,
    onSaved: (result) => select(result.executionId),
    stale: [queries.botTeams.history.key(), queries.botTeams.list.key()],
  });
  const disabled = offline || start.pending || !lead;
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 py-3">
      {!team.archived ? (
        lead ? (
          <form
            className="flex flex-col gap-2 rounded-xl border bg-card p-3 focus-within:border-ring"
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled && text.trim() && ticket !== null && budgetCents !== undefined)
                start.run();
            }}
          >
            {draft && source ? (
              <DraftSource
                source={source}
                bots={bots}
                picked={reusable}
                clear={clear}
                disabled={start.pending}
                toggle={(id, on) => {
                  setPicked(selectedDraftFiles(reusable, id, on));
                  setNonce(newClientId());
                }}
              />
            ) : null}
            <Textarea
              className="min-h-20 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
              aria-label={t`Team request`}
              placeholder={t`Ask ${lead.name} to lead a task…`}
              value={text}
              maxLength={THREAD_MESSAGE_TEXT_MAX_LENGTH}
              disabled={start.pending}
              onChange={(event) => {
                setText(event.target.value);
                setNonce(newClientId());
              }}
            />
            <WorkflowPicker
              team={team}
              bots={bots}
              version={version}
              disabled={disabled}
              change={(v) => {
                setVersion(v);
                setPartners([]);
                setNonce(newClientId());
              }}
            />
            {!version && availablePartners.length ? (
              <Disclosure
                summary={t`Invite teams`}
                summaryClassName="text-body-sm text-muted-foreground"
              >
                {availablePartners.map((p) => {
                  const checked = partners.some((item) => item.id === p.id);
                  return (
                    <Label className="py-1" key={p.id}>
                      <Checkbox
                        checked={checked}
                        disabled={disabled || (!checked && partners.length >= 5)}
                        onCheckedChange={(on) => {
                          setPartners(selectPartner(partners, p, on));
                          setNonce(newClientId());
                        }}
                      />
                      {p.definition.name}
                    </Label>
                  );
                })}
              </Disclosure>
            ) : null}
            <Disclosure
              summary={t`Model budget`}
              summaryClassName="text-body-sm text-muted-foreground"
            >
              <BudgetInput
                value={budget}
                disabled={start.pending}
                onChange={(v) => {
                  setBudget(v);
                  setNonce(newClientId());
                }}
              />
            </Disclosure>
            {board ? (
              <Disclosure
                open={ticketOpen}
                onOpenChange={setTicketOpen}
                summary={
                  ticketOpen || ticketKey === "none"
                    ? t`Board ticket`
                    : ticketKey === "new"
                      ? t`New ticket`
                      : t`Linked ticket`
                }
                summaryClassName="text-body-sm text-muted-foreground"
                contentClassName="grid gap-2 pt-2"
              >
                <OptionSelect
                  aria-label={t`Board ticket`}
                  disabled={disabled}
                  options={teamTicketChoices(available.data?.tickets)}
                  value={ticketKey}
                  onValueChange={(key) => {
                    setTicketKey(key);
                    setNonce(newClientId());
                  }}
                />
                {ticketKey === "new" ? (
                  <Input
                    aria-label={t`Public ticket title`}
                    placeholder={t`Public ticket title`}
                    disabled={disabled}
                    maxLength={TICKET_TITLE_MAX_LENGTH}
                    value={publicTitle}
                    onChange={(e) => {
                      setPublicTitle(e.target.value);
                      setNonce(newClientId());
                    }}
                  />
                ) : null}
                {available.error ? (
                  <Notice tone="error">{errorText(available.error)}</Notice>
                ) : null}
              </Disclosure>
            ) : null}
            {files.map(({ id, file }) => (
              <Button
                key={id}
                type="button"
                variant="secondary"
                className="max-w-full self-start"
                disabled={start.pending}
                aria-label={t`Remove ${file.name}`}
                onClick={() => {
                  setFiles(files.filter((f) => f.id !== id));
                  setNonce(newClientId());
                }}
              >
                <span className="truncate">{file.name}</span>
                <X />
              </Button>
            ))}
            <div className="flex items-center justify-between">
              <input
                type="file"
                hidden
                multiple
                ref={picker}
                onChange={(event) => {
                  const added = Array.from(event.currentTarget.files ?? []).map((file) => ({
                    file,
                    id: newClientId(),
                  }));
                  event.currentTarget.value = "";
                  setFiles([...files, ...added]);
                  setNonce(newClientId());
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t`Attach files`}
                onClick={() => picker.current?.click()}
                disabled={disabled || files.length + reusable.length >= ATTACHMENT_MAX_COUNT}
              >
                <Paperclip />
              </Button>
              <Button
                type="submit"
                disabled={
                  disabled ||
                  !text.trim() ||
                  ticket === null ||
                  budgetCents === undefined ||
                  files.length + reusable.length > ATTACHMENT_MAX_COUNT
                }
              >
                {start.pending ? <Spinner /> : <ArrowUp />}
                <Trans>Start</Trans>
              </Button>
            </div>
            {files.length + reusable.length > ATTACHMENT_MAX_COUNT ? (
              <Notice tone="warning">{t`Choose up to ${ATTACHMENT_MAX_COUNT} files.`}</Notice>
            ) : null}
          </form>
        ) : (
          <Notice tone="warning">{t`Lead unavailable`}</Notice>
        )
      ) : null}
      {history.error ? (
        <Notice tone="error">{errorText(history.error)}</Notice>
      ) : history.isPending ? (
        <Spinner />
      ) : null}
      {history.data?.length || before || filter.days || filter.status ? (
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <SectionHeading as="h2" className="me-auto">
              <Trans>My requests</Trans>
            </SectionHeading>
            <OptionSelect
              className="w-auto"
              aria-label={t`Period`}
              options={choices.periods}
              value={filter.days?.toString() ?? "all"}
              onValueChange={(period) => {
                setFilter({
                  ...filter,
                  days: period === "all" ? undefined : (Number(period) as TeamHistoryInput["days"]),
                });
                setBefore(undefined);
              }}
            />
            <OptionSelect
              className="w-auto"
              aria-label={t`Status`}
              options={choices.statuses}
              value={filter.status ?? "all"}
              onValueChange={(status) => {
                setFilter({
                  ...filter,
                  status: status === "all" ? undefined : (status as TeamExecution["status"]),
                });
                setBefore(undefined);
              }}
            />
          </div>
          {!history.isPending && !history.data?.length ? (
            <span className="text-body-sm text-muted-foreground">{t`No matching requests`}</span>
          ) : null}
          <ul className="divide-y">
            {history.data?.map((item) => (
              <li key={item.id}>
                <Button
                  variant="ghost"
                  className="h-auto w-full justify-start py-3 text-start"
                  onClick={() => select(item.id)}
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="truncate">{item.goal || t`Request unavailable`}</span>
                    <span className="text-body-sm font-normal text-muted-foreground">
                      {formatRelativeTime(item.createdAt, i18n.locale)}
                    </span>
                  </span>
                  {teamStatusLabel(item.status)}
                  <ChevronRight />
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            {before ? (
              <Button variant="ghost" onClick={() => setBefore(undefined)}>
                <Trans>Latest</Trans>
              </Button>
            ) : null}
            {history.data?.length === 30 ? (
              <Button variant="ghost" onClick={() => setBefore(history.data?.at(-1)?.id)}>
                <Trans>Older</Trans>
              </Button>
            ) : null}
          </div>
        </section>
      ) : (
        <div className="flex flex-col gap-3">
          {team.definition.members.map(({ botId, role }, index) => {
            const bot = bots.find((b) => b.id === botId);
            return (
              <div key={botId} className="flex items-center gap-3 px-2">
                {bot ? (
                  <BotAvatar
                    identity={bot.id}
                    color={bot.color}
                    avatarSet={bot.avatarSet}
                    size={32}
                  />
                ) : null}
                <div className="min-w-0">
                  <div className="truncate font-medium">{bot?.name ?? t`Unavailable`}</div>
                  {role && role !== bot?.name ? (
                    <div className="break-words text-body-sm text-muted-foreground">{role}</div>
                  ) : null}
                </div>
                {index === 0 ? (
                  <span className="ms-auto text-body-sm text-muted-foreground">{t`Lead`}</span>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function TeamExecutionView({
  id,
  team,
  onDraft,
  select,
  bots,
  offline,
}: Pick<Props, "select" | "bots" | "offline"> & {
  id: string;
  team?: BotTeam;
  onDraft?: (request: TeamExecution) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const query = useQuery(queries.botTeams.execution.queryOptions({ input: { id } }));
  const [confirm, setConfirm] = useState(false);
  const stop = useSave({
    save: (_, rpc) => rpc.botTeams.stop({ id }),
    onSaved: () => setConfirm(false),
    failed: t`Could not stop request`,
    stale: [
      queries.botTeams.execution.key(),
      queries.botTeams.history.key(),
      queries.botTeams.list.key(),
    ],
  });
  const run = !team || query.data?.teamId === team.id ? query.data : undefined;
  const disconnected = offline || !!query.error || query.fetchStatus !== "idle";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => select(null)}>
          <ArrowLeft />
          {team ? t`Requests` : t`Back`}
        </Button>
        {run ? (
          <>
            <span aria-live="polite" className="ms-auto text-body-sm text-muted-foreground">
              {run.confirmedAt
                ? t`Confirmed`
                : run.pausedAt
                  ? run.steps.some((s) => s.status === "running" || s.status === "leased")
                    ? t`Pausing…`
                    : t`Paused`
                  : teamStatusLabel(stop.pending ? "stopping" : run.status)}
            </span>
            <RequestHistory run={run} bots={bots} onDraft={disconnected ? undefined : onDraft} />
            <TeamUsageButton
              key={JSON.stringify([run.id, run.budgetCents])}
              run={run}
              offline={disconnected}
            />
            <TeamActions key={run.revision} run={run} bots={bots} offline={disconnected} />
            {run.canStop ? (
              <Button
                variant="outline"
                onClick={() => setConfirm(true)}
                disabled={disconnected || stop.pending}
              >
                <Square />
                <Trans>Stop</Trans>
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
      {query.error ? <Notice tone="error">{errorText(query.error)}</Notice> : null}
      {run?.cycleBlocked ? (
        <Notice tone="warning">{t`Blocked a request back to a parent team.`}</Notice>
      ) : null}
      {run?.limitReason ? <Notice tone="warning">{teamHoldLabel(run.limitReason)}</Notice> : null}
      {run?.leadUnavailable && run.status !== "completed" && run.status !== "cancelled" ? (
        <Notice tone="warning">{t`Lead unavailable. New assignments are blocked.`}</Notice>
      ) : null}
      {query.isPending ? (
        <Spinner />
      ) : run ? (
        <TeamFlow run={run} bots={bots} offline={disconnected} />
      ) : null}
      {confirm ? (
        <ConfirmDialog
          title={t`Stop this request?`}
          description={t`Work already done and external actions may remain.`}
          confirmLabel={t`Stop`}
          busy={stop.pending}
          confirmDisabled={disconnected}
          onCancel={() => setConfirm(false)}
          onConfirm={() => stop.run()}
        />
      ) : null}
    </div>
  );
}
