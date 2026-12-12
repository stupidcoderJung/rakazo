import { useLingui } from "@lingui/react/macro";
import type { ListedBot, TeamExecution } from "@rakazo/contracts";
import type { draftMaterials } from "@rakazo/core";
import { teamChangeLog, teamRoleLabel } from "@rakazo/i18n/activity";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure,
  Label,
} from "@rakazo/ui-web";
import { History, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

export function DraftSource({
  source,
  bots,
  picked,
  clear,
  disabled,
  toggle,
}: {
  source: ReturnType<typeof draftMaterials>;
  bots: ListedBot[];
  picked: string[];
  clear: () => void;
  disabled: boolean;
  toggle: (id: string, on: boolean) => void;
}) {
  const { t } = useLingui();
  return (
    <div className="grid gap-2 border-b pb-2 text-body-sm">
      <div className="flex items-center justify-between">
        <span>{t`From a previous request`}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label={t`Discard draft`}
          onClick={clear}
        >
          <X />
        </Button>
      </div>
      {source.changes.map((c) => (
        <span key={c.botId}>
          {bots.find((b) => b.id === c.botId)?.name ?? t`Unavailable`}{" "}
          <span className="text-muted-foreground">
            {teamRoleLabel(c.from, c.wasLead)} → {teamRoleLabel(c.to, c.lead)}
          </span>
        </span>
      ))}
      {source.files.map((file) => (
        <Label key={file.id}>
          <Checkbox
            checked={picked.includes(file.id)}
            disabled={disabled || !file.available}
            onCheckedChange={(v) => toggle(file.id, v)}
          />
          {file.name}
          {file.available ? null : <span className="text-muted-foreground">{t`Unavailable`}</span>}
        </Label>
      ))}
    </div>
  );
}

export function RequestHistory({
  run,
  bots,
  onDraft,
}: {
  run: TeamExecution;
  bots: ListedBot[];
  onDraft?: (request: TeamExecution) => void;
}) {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState(false);
  const name = (id: string) => bots.find((b) => b.id === id)?.name ?? t`Unavailable`;
  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        aria-label={t`Request history`}
        title={t`Request history`}
        onClick={() => setOpen(true)}
      >
        <History />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] gap-4 overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t`Request history`}</DialogTitle>
          </DialogHeader>
          {run.workflowVersion ? <span>{t`Workflow v${run.workflowVersion}`}</span> : null}
          {run.sourceExecutionId ? (
            <Link
              className="text-body-sm underline"
              to={`/app/bot-teams/request/${encodeURIComponent(run.sourceExecutionId)}`}
            >{t`Original request`}</Link>
          ) : null}
          <Disclosure summary={`${run.roster.name} v${run.version}`}>
            {run.roster.members.map((m, i) => (
              <p key={m.botId} className="mt-2 break-words text-body-sm">
                {name(m.botId)}{" "}
                <span className="text-muted-foreground">{teamRoleLabel(m.role, i === 0)}</span>
              </p>
            ))}
          </Disclosure>
          <ol className="divide-y text-body-sm">
            {open
              ? teamChangeLog(run, name).map(({ at, title, detail, target }, index) => (
                  <li key={at + index} className="grid gap-1 py-2">
                    <time className="text-muted-foreground" dateTime={at}>
                      {new Date(at).toLocaleString(i18n.locale)}
                    </time>
                    {target ? (
                      <Link
                        className="underline"
                        to={`/app/${encodeURIComponent(target.botId)}?m=${encodeURIComponent(target.messageId)}`}
                      >
                        {title}
                      </Link>
                    ) : detail ? (
                      <Disclosure summary={title}>
                        <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                          {detail}
                        </p>
                      </Disclosure>
                    ) : (
                      <span>{title}</span>
                    )}
                  </li>
                ))
              : null}
          </ol>
          {onDraft && run.goal ? (
            <DialogFooter>
              <Button onClick={() => onDraft(run)}>{t`Use as draft`}</Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
