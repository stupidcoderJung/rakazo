import { useLingui } from "@lingui/react/macro";
import { useRepositoryInput } from "@rakazo/chat-ui/hooks";
import type {
  ListedBot,
  WorkspaceAccount,
  WorkspaceChange,
  WorkspaceService,
} from "@rakazo/contracts";
import {
  accessChoices,
  workspaceBotOptions,
  workspaceEventLabel,
  workspaceServiceChoices,
} from "@rakazo/i18n/activity";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Disclosure,
  Input,
  OptionSelect,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

export function TeamAccounts({
  bots,
  offline,
  openPage,
}: {
  bots: ListedBot[];
  offline: boolean;
  openPage: (id: string) => void;
}) {
  const { t } = useLingui();
  const api = useSpaceQueries().botTeams;
  const info = useQuery(api.accounts.queryOptions());
  const [service, pickService] = useState<WorkspaceService>("wiki");
  const [id, select] = useState("");
  const accounts = info.data?.accounts ?? [];
  const options = workspaceBotOptions(bots, accounts);
  if (!info.data?.canManage || !options.length) return null;
  const active = options.find((o) => o.value === id);
  const account = accounts.find((a) => a.botId === id && a.service === service);
  return (
    <>
      <Button
        aria-label={t`Bot access`}
        title={t`Bot access`}
        variant="ghost"
        size="icon"
        onClick={() => select(options[0]!.value)}
      >
        <KeyRound />
      </Button>
      {active ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) select("");
          }}
        >
          <DialogContent size="md" className="gap-4 p-6">
            <DialogHeader>
              <DialogTitle>{t`Bot access`}</DialogTitle>
            </DialogHeader>
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-1">
              <OptionSelect
                aria-label={t`Bot`}
                options={options}
                value={id}
                onValueChange={select}
              />
              <OptionSelect
                aria-label={t`Service`}
                options={workspaceServiceChoices()}
                value={service}
                onValueChange={(v) => pickService(v === "repository" ? "repository" : "wiki")}
              />
              <AccountForm
                key={JSON.stringify([id, service, account?.version])}
                service={service}
                botId={id}
                account={account}
                active={active.active}
                offline={offline}
                openPage={(target) => {
                  select("");
                  openPage(target);
                }}
              />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
function AccountForm({
  service,
  botId,
  account,
  active,
  offline,
  openPage,
}: {
  service: WorkspaceService;
  botId: string;
  account?: WorkspaceAccount;
  active: boolean;
  offline: boolean;
  openPage: (id: string) => void;
}) {
  const { t } = useLingui();
  const api = useSpaceQueries().botTeams;
  const credentials = useRepositoryInput(service, account);
  const remote = service === "repository";
  const version = account?.version ?? 0;
  const [access, choose] = useState(account?.access ?? "read");
  const [confirm, setConfirm] = useState<"rotate" | "disconnect">();
  const [history, show] = useState(false);
  const [cursor, older] = useState<string>();
  const log = useQuery(
    api.accountHistory.queryOptions({ input: { botId, service, cursor }, enabled: history }),
  );
  const save = useSave<WorkspaceChange>({
    save: (input, rpc) => rpc.botTeams.changeAccount(credentials.withConnection(input)),
    stale: [api.accounts.key(), api.accountHistory.key()],
    failed: t`Could not update access`,
    onFailed: () => setConfirm(undefined),
    onSaved: () => setConfirm(undefined),
  });
  const change = (disconnect = false) =>
    save.run({ botId, version, service, access: disconnect ? null : access });
  const busy = offline || save.pending;
  const choices = [...accessChoices()];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">
          {account?.destination?.login ?? t`Access`}
          {version ? <span className="ms-2 text-muted-foreground">{`v${version}`}</span> : null}
        </span>
        <OptionSelect
          aria-label={t`Access`}
          value={access}
          className="w-auto"
          options={choices}
          disabled={busy || !active || !!confirm}
          onValueChange={(value) => choose(value === "edit" ? "edit" : "read")}
        />
      </div>
      {remote && active ? (
        <div className="grid gap-2">
          <Input
            aria-label={t`Server URL`}
            placeholder="https://…"
            inputMode="url"
            value={credentials.server}
            autoComplete="off"
            disabled={busy || !!confirm}
            onChange={(e) => credentials.setServer(e.target.value)}
          />
          <Input
            aria-label={t`Repository`}
            placeholder={t`Owner/repository`}
            value={credentials.project}
            autoComplete="off"
            disabled={busy || !!confirm}
            onChange={(e) => credentials.setProject(e.target.value)}
          />
          <Input
            aria-label={t`Access token`}
            placeholder={t`Access token`}
            value={credentials.token}
            type="password"
            autoComplete="new-password"
            disabled={busy || !!confirm}
            onChange={(e) => credentials.setToken(e.target.value)}
          />
        </div>
      ) : null}
      {confirm ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="me-auto">
            {confirm === "disconnect" ? t`Disconnect this bot?` : t`Replace this token?`}
          </span>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirm(undefined)}
          >{t`Cancel`}</Button>
          <Button
            disabled={busy}
            onClick={() => change(confirm === "disconnect")}
          >{t`Confirm`}</Button>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          {account?.access ? (
            <Button
              className="me-auto"
              variant="outline"
              disabled={busy}
              onClick={() => setConfirm("disconnect")}
            >{t`Disconnect`}</Button>
          ) : null}
          {active ? (
            <Button
              disabled={busy || !credentials.valid}
              onClick={() => (account?.access ? setConfirm("rotate") : change())}
            >
              {account?.access ? t`Replace token` : t`Connect`}
            </Button>
          ) : null}
        </div>
      )}
      {version ? (
        <Disclosure summary={t`History`} open={history} onOpenChange={show}>
          <div className="grid gap-3 pt-3">
            {log.error ? <Notice tone="error">{errorText(log.error)}</Notice> : null}
            {log.data?.entries.map((entry) => {
              const label = workspaceEventLabel(entry);
              return (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-sm"
                >
                  <div className="me-auto">
                    <p>{label.title}</p>
                    <p className="text-muted-foreground">{label.detail}</p>
                  </div>
                  {entry.target &&
                  ["create", "read", "edit", "comment", "restore"].includes(entry.action) ? (
                    <Button
                      variant="ghost"
                      onClick={() => openPage(entry.target!)}
                    >{t`Open page`}</Button>
                  ) : null}
                  {entry.executionId && entry.stepId ? (
                    <Link
                      className="underline"
                      to={`/app/bot-teams/request/${entry.executionId}?step=${entry.stepId}`}
                    >{t`Open request`}</Link>
                  ) : null}
                </div>
              );
            })}
            {log.data?.next ? (
              <Button variant="outline" onClick={() => older(log.data?.next)}>{t`Older`}</Button>
            ) : null}
            {cursor ? (
              <Button variant="ghost" onClick={() => older(undefined)}>{t`Latest`}</Button>
            ) : null}
          </div>
        </Disclosure>
      ) : null}
    </>
  );
}
