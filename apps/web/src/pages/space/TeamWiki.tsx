import { useLingui } from "@lingui/react/macro";
import { useTeamWiki } from "@rakazo/chat-ui/hooks";
import type { WikiWrite } from "@rakazo/contracts";
import { wikiByline, wikiEditLabel, wikiLinkOptions } from "@rakazo/i18n/activity";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, Plus, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

export function TeamWiki({
  offline,
  close,
  pageId,
}: {
  offline: boolean;
  close: () => void;
  pageId: string;
}) {
  const { t } = useLingui();
  const w = useTeamWiki(pageId);
  const { draft, read } = w;
  const api = useSpaceQueries().botTeams;
  const list = useQuery(
    api.wikiSearch.queryOptions({ input: w.searchInput, enabled: !read.pageId && !draft }),
  );
  const article = useQuery(api.wikiRead.queryOptions({ input: read, enabled: !!read.pageId }));
  const requests = useQuery(api.wikiRequests.queryOptions({ enabled: w.linking }));
  const page = article.data;
  const save = useSave<WikiWrite, { pageId: string }>({
    save: (input, rpc) => rpc.botTeams.wikiWrite(input),
    stale: [api.wikiSearch.key(), api.wikiRead.key()],
    failed: t`Could not save`,
    onSaved: w.saved,
    onFailed: () => {
      if (read.pageId) void article.refetch();
    },
  });
  const busy = offline || save.pending;
  const error = read.pageId ? article.error : list.error;
  const request = (id?: string) =>
    id ? (
      <Link
        className="text-sm underline"
        to={`/app/bot-teams/request/${encodeURIComponent(id)}`}
      >{t`Open request`}</Link>
    ) : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.pending) {
          if (draft) w.cancel();
          else close();
        }
      }}
    >
      <DialogContent size="md" className="gap-4 p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pe-8">
            {read.pageId && !draft ? (
              <Button variant="ghost" size="icon" aria-label={t`Back`} onClick={w.back}>
                <ChevronLeft />
              </Button>
            ) : null}
            {wikiEditLabel(draft)}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-1">
          {error ? <Notice tone="error">{errorText(error)}</Notice> : null}
          {draft ? (
            <>
              {"title" in draft ? (
                <Input
                  aria-label={t`Title`}
                  placeholder={t`Title`}
                  autoFocus
                  maxLength={160}
                  value={draft.title}
                  onChange={(e) => w.update({ title: e.target.value })}
                />
              ) : null}
              {"text" in draft ? (
                <Textarea
                  className={draft.action === "comment" ? "min-h-24" : "min-h-56"}
                  aria-label={draft.action === "comment" ? t`Comment` : t`Page content`}
                  placeholder={draft.action === "comment" ? t`Comment` : t`Page content`}
                  maxLength={draft.action === "comment" ? 4000 : 24000}
                  value={draft.text}
                  onChange={(e) => w.update({ text: e.target.value })}
                />
              ) : (
                <p>{page?.title}</p>
              )}
              {page && w.changed(page) ? (
                <>
                  <Notice tone="warning">{t`A newer version is available.`}</Notice>
                  {draft.action === "edit" ? (
                    w.reviewing ? (
                      <>
                        <SectionHeading>{page.title}</SectionHeading>
                        <p className="whitespace-pre-wrap break-words text-sm">{page.text}</p>
                        <Button
                          variant="outline"
                          onClick={() => w.rebase(page)}
                        >{t`Keep editing my draft`}</Button>
                      </>
                    ) : (
                      <Button
                        variant="outline"
                        onClick={() => w.showLatest(true)}
                      >{t`Review latest`}</Button>
                    )
                  ) : null}
                </>
              ) : null}
              {w.linking ? (
                <OptionSelect
                  aria-label={t`Link request`}
                  value={draft.executionId ?? "none"}
                  options={wikiLinkOptions(requests.data)}
                  onValueChange={(v) => w.update({ executionId: v === "none" ? undefined : v })}
                />
              ) : null}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {!w.linking ? (
                  <Button
                    variant="ghost"
                    className="me-auto"
                    onClick={() => w.link(true)}
                  >{t`Link request`}</Button>
                ) : null}
                <Button
                  variant="ghost"
                  disabled={save.pending}
                  onClick={w.cancel}
                >{t`Cancel`}</Button>
                <Button
                  disabled={busy || !w.valid || !!(page && w.changed(page))}
                  onClick={() => save.run(draft)}
                >
                  {draft.action === "restore"
                    ? t`Restore`
                    : draft.action === "comment"
                      ? t`Post`
                      : t`Save`}
                </Button>
              </div>
            </>
          ) : read.pageId ? (
            page ? (
              <>
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <SectionHeading variant="title" className="break-words">
                      {page.title}
                    </SectionHeading>
                    <p className="text-sm text-muted-foreground">{wikiByline(page)}</p>
                  </div>
                  <Button variant="outline" disabled={busy} onClick={() => w.begin(page)}>
                    {page.version === page.current ? t`Edit` : t`Restore`}
                  </Button>
                </div>
                <p className="whitespace-pre-wrap break-words text-sm">{page.text}</p>
                {request(page.executionId)}
                <div className="flex items-center justify-between border-t pt-3">
                  <SectionHeading>{t`History`}</SectionHeading>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => w.begin(page, true)}
                  >{t`Add comment`}</Button>
                </div>
                {page.entries.map((entry) => (
                  <div className="space-y-1 break-words text-sm" key={entry.id}>
                    {entry.version ? (
                      <Button
                        variant="link"
                        className="h-auto whitespace-normal p-0 text-start"
                        disabled={entry.version === page.version}
                        onClick={() =>
                          w.view(
                            read.pageId,
                            entry.version === page.current ? undefined : entry.version!,
                          )
                        }
                      >
                        {wikiByline(entry)}
                      </Button>
                    ) : (
                      <>
                        <p className="text-muted-foreground">{wikiByline(entry)}</p>
                        <p className="whitespace-pre-wrap">{entry.comment}</p>
                      </>
                    )}
                    {entry.version !== page.version ? request(entry.executionId) : null}
                  </div>
                ))}
                {page.next ? (
                  <Button variant="outline" onClick={() => w.more(page.next)}>{t`Older`}</Button>
                ) : null}
                {read.cursor ? (
                  <Button variant="ghost" onClick={() => w.more()}>{t`Latest`}</Button>
                ) : null}
              </>
            ) : article.isPending ? (
              <Spinner />
            ) : null
          ) : (
            <>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  w.submit();
                }}
              >
                <Input
                  autoFocus
                  aria-label={t`Search wiki`}
                  placeholder={t`Search wiki`}
                  value={w.search}
                  maxLength={200}
                  onChange={(e) => w.setSearch(e.target.value)}
                />
                <Button type="submit" variant="ghost" size="icon" aria-label={t`Search`}>
                  <Search />
                </Button>
                <Button type="button" disabled={busy} onClick={() => w.begin()}>
                  <Plus />
                  {t`New page`}
                </Button>
              </form>
              {list.isPending ? <Spinner /> : null}
              {list.data?.pages.map((item) => (
                <Button
                  variant="ghost"
                  className="h-auto justify-start whitespace-normal text-start"
                  key={item.pageId}
                  onClick={() => w.view(item.pageId)}
                >
                  <span className="min-w-0 break-words">
                    {item.title}
                    <span className="block text-sm text-muted-foreground">{wikiByline(item)}</span>
                  </span>
                </Button>
              ))}
              {list.data && !list.data.pages.length ? (
                <p className="text-sm text-muted-foreground">{t`No pages found`}</p>
              ) : null}
              {list.data?.next ? (
                <Button
                  variant="outline"
                  onClick={() => w.setCursor(list.data?.next)}
                >{t`More`}</Button>
              ) : null}
              {w.searchInput.cursor ? (
                <Button variant="ghost" onClick={() => w.setCursor(undefined)}>{t`Latest`}</Button>
              ) : null}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
