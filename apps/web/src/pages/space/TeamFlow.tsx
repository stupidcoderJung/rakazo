import { useLingui } from "@lingui/react/macro";
import type { ListedBot, TeamExecution, TeamStep } from "@rakazo/contracts";
import type { TeamNode } from "@rakazo/core";
import { currentTeamStep, requestGraph, teamTransfers } from "@rakazo/core";
import { runStatusLabel, teamTaskLabel } from "@rakazo/i18n/activity";
import {
  BotAvatar,
  Button,
  buttonVariants,
  Disclosure,
  SectionHeading,
  Spinner,
} from "@rakazo/ui-web";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  GitFork,
  List,
  Maximize,
  Minus,
  Plus,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { TeamActions } from "./TeamActions";
import { StepUsage } from "./TeamUsage";
export function TeamFlow({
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
  const graph = requestGraph(run, selected);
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
          <span className="truncate font-medium">{n.partner?.name ?? name(n.step)}</span>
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
                {source
                  ? t`${name(source.step)} → ${name(node.step)}`
                  : (node.partner?.name ?? name(node.step))}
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
