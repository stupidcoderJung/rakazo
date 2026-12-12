import { Trans, useLingui } from "@lingui/react/macro";
import type {
  BotTeam,
  ListedBot,
  TeamExecution,
  TeamHistoryInput,
  TeamStep,
} from "@rakazo/contracts";
import {
  ATTACHMENT_MAX_COUNT,
  THREAD_MESSAGE_TEXT_MAX_LENGTH,
  TICKET_TITLE_MAX_LENGTH,
} from "@rakazo/contracts";
import type { TeamNode } from "@rakazo/core";
import {
  currentTeamStep,
  draftMaterials,
  inferAttachmentMimeType,
  newClientId,
  selectedDraftFiles,
  teamBudgetCents,
  teamGraph,
  teamTicket,
  teamTransfers,
} from "@rakazo/core";
import {
  formatRelativeTime,
  runStatusLabel,
  teamHistoryChoices,
  teamHoldLabel,
  teamStatusLabel,
  teamTaskLabel,
  teamTicketChoices,
} from "@rakazo/i18n/activity";
import {
  BotAvatar,
  Button,
  buttonVariants,
  Disclosure,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  GitFork,
  List,
  Maximize,
  Minus,
  Paperclip,
  Plus,
  Square,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Notice } from "../../components/Notice";
import { prepareImage } from "../../lib/composer/prepare-image";
import { uploadArtifactFile } from "../../lib/pages/artifact-open";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { useLab } from "../../lib/use-lab";
import { TeamActions } from "./TeamActions";
import { DraftSource, RequestHistory } from "./TeamHistory";
import { BudgetInput, StepUsage, TeamUsageButton } from "./TeamUsage";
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
                setNonce(newClientId());
              }}
            />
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
function TeamFlow({
  run,
  bots,
  offline,
}: {
  run: TeamExecution;
  bots: ListedBot[];
  offline: boolean;
}) {
  const { t, i18n } = useLingui();
  const [params] = useSearchParams();
  const [selected, selectNode] = useState<string | undefined>(
    () => params.get("step") ?? undefined,
  );
  const [edge, setEdge] = useState<string>();
  function setSelected(id: string, from?: string) {
    selectNode(id);
    setEdge(from);
  }
  const [list, setList] = useState(false);
  const [zoomOverride, setZoom] = useState<number>();
  const [availableWidth, setAvailableWidth] = useState<number>();
  const area = useRef<HTMLElement>(null);
  const graph = teamGraph(run.steps, run.tasks);
  const node =
    graph.find(
      (n) =>
        n.step.id === selected ||
        n.messages.some((m) => m.id === selected) ||
        (!!n.task &&
          selected === `pending.${n.task.key}` &&
          n.task.attempts[0]?.runId === n.step.id),
    ) ??
    graph.find((n) => currentTeamStep(n).status.startsWith("waiting")) ??
    graph.findLast((n) => !n.planned);
  const byBot = new Map(bots.map((bot) => [bot.id, bot]));
  const name = (step: TeamStep) => byBot.get(step.botId)?.name ?? t`Unavailable`;
  const title = (step: TeamStep) =>
    step.intent === "result"
      ? t`Review`
      : step.parentRunId
        ? step.instruction || t`Task`
        : t`Request`;
  const levels = new Map<number, TeamNode[]>();
  for (const item of graph) {
    const row = levels.get(item.level) ?? [];
    row.push(item);
    levels.set(item.level, row);
  }
  const cellWidth = (n: TeamNode) => Math.max(228, n.inputs.length * 36 + 12);
  const rowWidth = (row: TeamNode[]) => row.reduce((w, n) => w + cellWidth(n), 0);
  const port = (n: TeamNode, index: number) => (index - (n.inputs.length - 1) / 2) * 36;
  const width = Math.max(228, ...Array.from(levels.values(), rowWidth));
  const height = levels.size * 152 - 32;
  useLayoutEffect(() => {
    const view = area.current;
    if (list || !view || typeof ResizeObserver === "undefined") return;
    const measure = () => setAvailableWidth(view.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    measure();
    return () => observer.disconnect();
  }, [list]);
  const zoom =
    zoomOverride ??
    (availableWidth ? Math.max(0.72, Math.min(1, (availableWidth - 8) / width)) : 1);
  const cells = graph.map((n) => {
    const row = levels.get(n.level)!;
    return {
      node: n,
      x: (width - rowWidth(row)) / 2 + rowWidth(row.slice(0, row.indexOf(n))) + cellWidth(n) / 2,
      y: n.level * 152 + 12,
    };
  });
  const positions = new Map(cells.map((c) => [c.node.step.id, c]));
  const active = node ? currentTeamStep(node) : undefined;
  const messageId = active?.actionMessageId ?? active?.sourceMessageId;
  const source = edge && node?.inputs.includes(edge) ? positions.get(edge)?.node : undefined;
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const messages = source ? [] : (node?.messages ?? []);
  const deliveries = node && source ? teamTransfers(source, node) : [];
  function card(n: TeamNode) {
    const bot = byBot.get(n.step.botId);
    const state = currentTeamStep(n).status;
    return (
      <Button
        key={n.step.id}
        variant="outline"
        aria-pressed={node === n}
        onClick={() => setSelected(n.step.id)}
        className={`flex h-auto min-h-24 w-full flex-col items-stretch gap-1 px-3 text-start font-normal ${node === n ? "border-foreground bg-muted" : ""}`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {bot ? (
            <BotAvatar identity={bot.id} color={bot.color} avatarSet={bot.avatarSet} size={22} />
          ) : null}
          <span className="truncate font-medium">{name(n.step)}</span>
        </span>
        <span className="truncate">{n.task?.purpose ?? title(n.step)}</span>
        <span className="flex items-center gap-1 text-body-sm text-muted-foreground">
          {state === "completed" ? <Check /> : state === "running" ? <Spinner /> : null}
          {teamTaskLabel(n.task, n.planned, state)}
        </span>
      </Button>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        <SectionHeading as="h2" variant="title" className="me-auto min-w-0 flex-1 truncate">
          {run.goal || t`Request unavailable`}
        </SectionHeading>
        {!list ? (
          <>
            <Button
              size="icon"
              variant="ghost"
              disabled={zoom <= 0.5}
              aria-label={t`Zoom out`}
              onClick={() => setZoom(Math.max(0.5, zoom - 0.2))}
            >
              <Minus />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              disabled={zoom >= 2}
              aria-label={t`Zoom in`}
              onClick={() => setZoom(Math.min(2, zoom + 0.2))}
            >
              <Plus />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t`Fit to view`}
              onClick={() => {
                const view = area.current;
                if (view)
                  setZoom(
                    Math.min(1, (view.clientWidth - 8) / width, (view.clientHeight - 8) / height),
                  );
              }}
            >
              <Maximize />
            </Button>
          </>
        ) : null}
        <Button
          size="icon"
          variant="ghost"
          aria-label={list ? t`Graph` : t`List`}
          onClick={() => setList(!list)}
        >
          {list ? <GitFork /> : <List />}
        </Button>
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {list ? (
          <ol className="flex flex-col gap-2">
            {graph.map((n) => (
              <li key={n.step.id}>
                {n.inputs.map((id) =>
                  positions.has(id) ? (
                    <Button
                      key={id}
                      variant="ghost"
                      size="sm"
                      onClick={() => setSelected(n.step.id, id)}
                    >
                      <ArrowUp />
                      {name(positions.get(id)!.node.step)}
                    </Button>
                  ) : null,
                )}
                {card(n)}
              </li>
            ))}
          </ol>
        ) : (
          <section
            ref={area}
            onPointerDown={(event) => {
              if (
                event.pointerType !== "mouse" ||
                event.button !== 0 ||
                (event.target as Element).closest("button")
              )
                return;
              const view = event.currentTarget;
              view.setPointerCapture(event.pointerId);
              drag.current = {
                x: event.clientX,
                y: event.clientY,
                left: view.scrollLeft,
                top: view.scrollTop,
              };
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (start)
                event.currentTarget.scrollTo(
                  start.left + start.x - event.clientX,
                  start.top + start.y - event.clientY,
                );
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
            className="min-h-64 overflow-auto rounded-xl border bg-muted/40 lg:h-[min(62vh,40rem)]"
            aria-label={t`Task graph`}
          >
            <div
              className="relative mx-auto overflow-clip"
              style={{ width: width * zoom, height: height * zoom }}
            >
              <div
                className="absolute left-0 top-0 origin-top-left"
                style={{ width, height, transform: `scale(${zoom})` }}
              >
                <svg
                  aria-hidden="true"
                  width={width}
                  height={height}
                  className="absolute inset-0 text-muted-foreground"
                >
                  {cells.flatMap(({ node: n, x, y }) =>
                    n.inputs.map((id, index) => {
                      const from = positions.get(id);
                      return from ? (
                        <path
                          key={JSON.stringify([id, n.step.id])}
                          fill="none"
                          stroke="currentColor"
                          d={`M ${from.x} ${from.y + 96} V ${y - 24} H ${x + port(n, index)} V ${y}`}
                        />
                      ) : null;
                    }),
                  )}
                </svg>
                {cells.map(({ node: n, x, y }) => (
                  <div
                    key={n.step.id}
                    className="absolute"
                    style={{ top: y, left: x - 104, width: 208 }}
                  >
                    {n.inputs.map((id, index) => (
                      <Button
                        key={id}
                        size="icon"
                        variant="outline"
                        className="absolute -top-10 -translate-x-1/2 rounded-full bg-background dark:bg-background"
                        style={{ left: 104 + port(n, index) }}
                        aria-label={
                          n.planned
                            ? t`Prerequisite for ${name(n.step)} from ${name(positions.get(id)!.node.step)}`
                            : t`Messages to ${name(n.step)} from ${name(positions.get(id)!.node.step)}`
                        }
                        onClick={() => setSelected(n.step.id, id)}
                      >
                        <ArrowDown />
                      </Button>
                    ))}
                    {card(n)}
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}
        {node && active ? (
          <section
            aria-live="polite"
            className="flex min-w-0 flex-col items-start gap-4 rounded-xl border bg-card p-4"
          >
            <div>
              <SectionHeading as="h3">
                {source ? t`${name(source.step)} → ${name(node.step)}` : name(node.step)}
              </SectionHeading>
              <span className="text-body-sm text-muted-foreground">
                {teamTaskLabel(node.task, node.planned, active.status)}
              </span>
            </div>
            {node.messages.some((s) => s.outcomeUnknown) ? (
              <Notice tone="warning">{t`Check the external action before retrying.`}</Notice>
            ) : null}
            {active.error ? <Notice tone="error">{active.error}</Notice> : null}
            {!source && node.task ? (
              <TeamActions
                key={JSON.stringify([node.task.key, run.revision])}
                run={run}
                bots={bots}
                task={node.task}
                offline={offline}
              />
            ) : null}
            {source ? (
              <Button
                variant="link"
                className="h-auto p-0"
                onClick={() => setSelected(node.step.id)}
              >
                {node.task?.purpose ?? title(node.step)}
              </Button>
            ) : null}
            {!source && node.task ? (
              <div className="whitespace-pre-wrap break-words text-body-sm">
                {node.task.deliverable}
              </div>
            ) : null}
            {!source &&
              node.inputs.map((id) =>
                positions.has(id) ? (
                  <Button
                    key={id}
                    variant="link"
                    className="h-auto p-0"
                    onClick={() => setSelected(id)}
                  >
                    <ArrowUp />
                    {name(positions.get(id)!.node.step)}
                  </Button>
                ) : null,
              )}
            {source && deliveries.length === 0 ? (
              <span className="text-body-sm text-muted-foreground">{t`No messages`}</span>
            ) : null}
            {deliveries.map((d) => (
              <div className="grid w-full gap-1 text-body-sm" key={d.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {deliveries.length > 1 ? (
                    <span>{byBot.get(d.from)?.name ?? t`Unavailable`}</span>
                  ) : null}
                  <time className="text-muted-foreground" dateTime={d.at}>
                    {new Date(d.at).toLocaleString(i18n.locale)}
                  </time>
                </div>
                <p className="whitespace-pre-wrap break-words">{d.text}</p>
                {d.files.map((file) => (
                  <Link
                    key={file.id}
                    className="truncate underline"
                    to={`/app/artifacts/${encodeURIComponent(file.id)}`}
                  >
                    {file.name}
                  </Link>
                ))}
                {byBot.has(d.to) ? (
                  <Link
                    className="w-fit underline"
                    to={`/app/${encodeURIComponent(d.to)}?m=${encodeURIComponent(d.id)}`}
                  >{t`Open chat`}</Link>
                ) : null}
              </div>
            ))}
            {messages.map((step, i) => (
              <div key={step.id} className="flex w-full flex-col gap-2">
                {step !== node.step ? <span className="font-medium">{name(step)}</span> : null}
                {step.files?.map((file) => (
                  <Link
                    key={file.id}
                    className="truncate underline"
                    to={`/app/artifacts/${encodeURIComponent(file.id)}`}
                  >
                    {file.name}
                  </Link>
                ))}
                {step.instruction && node.task && step === node.step ? (
                  <Disclosure
                    summary={t`Instructions`}
                    summaryClassName="text-body-sm text-muted-foreground"
                  >
                    <p className="mt-2 whitespace-pre-wrap break-words">{step.instruction}</p>
                  </Disclosure>
                ) : null}
                {step.instruction &&
                step.instruction !== messages[i - 1]?.result &&
                (!node.task || step !== node.step) ? (
                  <p className="whitespace-pre-wrap break-words text-body-sm">{step.instruction}</p>
                ) : null}
                {step.result ? (
                  <p className="whitespace-pre-wrap break-words border-t pt-2 text-body-sm">
                    {step.result}
                  </p>
                ) : null}
                {step.usage?.calls ? <StepUsage usage={step.usage} /> : null}
                {step.timeline && step.timeline.length > 1 ? (
                  step.timeline.map((attempt, i) => (
                    <span key={attempt.start + i} className="text-body-sm text-muted-foreground">
                      <span className="block font-medium">
                        {attempt.status ? runStatusLabel(attempt.status) : t`Interrupted`}
                      </span>
                      {new Date(attempt.start).toLocaleString(i18n.locale)}
                      {attempt.end ? (
                        <span> – {new Date(attempt.end).toLocaleTimeString(i18n.locale)}</span>
                      ) : null}
                    </span>
                  ))
                ) : (
                  <span className="text-body-sm text-muted-foreground">
                    <time dateTime={step.startedAt ?? step.createdAt}>
                      {new Date(step.startedAt ?? step.createdAt).toLocaleString(i18n.locale)}
                    </time>
                    {step.completedAt ? (
                      <span> – {new Date(step.completedAt).toLocaleTimeString(i18n.locale)}</span>
                    ) : null}
                  </span>
                )}
              </div>
            ))}
            {!source &&
              graph
                .filter((n) => n.inputs.includes(node.step.id))
                .map((n) => (
                  <Button
                    variant="link"
                    className="h-auto max-w-full p-0"
                    key={n.step.id}
                    onClick={() => setSelected(n.step.id)}
                  >
                    <ArrowDown />
                    <span className="truncate">{n.task?.purpose ?? title(n.step)}</span>
                  </Button>
                ))}
            {!source && byBot.has(active.botId) ? (
              <Link
                className={buttonVariants({ variant: "outline" })}
                to={`/app/${encodeURIComponent(active.botId)}${messageId ? `?m=${encodeURIComponent(messageId)}` : ""}`}
              >
                {active.needsApproval
                  ? t`Review approval`
                  : active.status.startsWith("waiting")
                    ? t`Respond in chat`
                    : t`Open chat`}
                <ChevronRight />
              </Link>
            ) : null}
          </section>
        ) : null}
      </div>
    </>
  );
}
