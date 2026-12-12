import { useLingui } from "@lingui/react/macro";
import { useTeamWiki } from "@rakazo/chat-ui/hooks";
import type { WikiWrite } from "@rakazo/contracts";
import { wikiByline, wikiEditLabel, wikiLinkOptions } from "@rakazo/i18n/activity";
import { router } from "expo-router";
import { Fragment } from "react";
import { Alert } from "react-native";
import { useSpaceChanges, useSpaceConnected } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { refreshRpcQueriesAfterInFlight, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { FormModalSheet } from "../native/form-modal-sheet";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";
import { LoadingIndicator } from "../ui/loading-indicator";
import { MenuPicker } from "../ui/menu-picker";

export function WikiSheet({ close, pageId }: { close: () => void; pageId: string }) {
  const { t } = useLingui();
  const w = useTeamWiki(pageId);
  const { draft, read } = w;
  const connected = useSpaceConnected();
  const list = useScreenQuery(rpcQuery("botTeams/wikiSearch", w.searchInput), {
    enabled: !read.pageId && !draft,
  });
  const article = useScreenQuery(rpcQuery("botTeams/wikiRead", read), { enabled: !!read.pageId });
  const requests = useScreenQuery(rpcQuery("botTeams/wikiRequests"), { enabled: w.linking });
  useSpaceChanges(
    "botTeams",
    () =>
      Promise.all([
        refreshRpcQueriesAfterInFlight("botTeams/wikiSearch"),
        refreshRpcQueriesAfterInFlight("botTeams/wikiRead"),
      ]).then(() => {}),
    true,
  );
  const save = useSave<WikiWrite, { pageId: string }>({
    save: (input, send) => send("botTeams/wikiWrite", input),
    stale: [
      rpcQuery("botTeams/wikiSearch", w.searchInput).queryKey.slice(0, -1),
      rpcQuery("botTeams/wikiRead", read).queryKey.slice(0, -1),
    ],
    onSaved: w.saved,
    onFailed: (e) => {
      if (read.pageId) void article.refetch();
      Alert.alert(errorText(e, t`Could not save`));
    },
  });
  const page = article.data;
  const error = read.pageId ? article.error : list.error;
  const link = (id?: string) =>
    id ? (
      <SettingsRow
        title={t`Open request`}
        chevron="right"
        onPress={() => {
          close();
          router.push({ pathname: "/bot-teams/request", params: { id } });
        }}
      />
    ) : null;
  const disabled = save.pending || !connected;
  return (
    <FormModalSheet
      title={wikiEditLabel(draft)}
      busy={save.pending}
      onClose={draft ? w.cancel : close}
      automaticallyAdjustKeyboardInsets
      confirmLabel={
        draft?.action === "restore" ? t`Restore` : draft?.action === "comment" ? t`Post` : t`Save`
      }
      canConfirm={!disabled && w.valid && !(page && w.changed(page))}
      onConfirm={draft ? () => save.run(draft) : undefined}
    >
      {error ? (
        <SettingsGroup>
          <SettingsRow title={errorText(error, t`Try again.`)} />
        </SettingsGroup>
      ) : null}
      {!connected ? (
        <SettingsGroup>
          <SettingsRow title={t`Reconnecting…`} />
        </SettingsGroup>
      ) : null}
      {draft ? (
        <>
          <SettingsGroup>
            {"title" in draft ? (
              <SettingsInputRow
                accessibilityLabel={t`Title`}
                placeholder={t`Title`}
                maxLength={160}
                value={draft.title}
                onChangeText={(title) => w.update({ title })}
              />
            ) : null}
            {"text" in draft ? (
              <SettingsInputRow
                multiline
                accessibilityLabel={draft.action === "comment" ? t`Comment` : t`Page content`}
                placeholder={draft.action === "comment" ? t`Comment` : t`Page content`}
                maxLength={draft.action === "comment" ? 4000 : 24000}
                value={draft.text}
                onChangeText={(text) => w.update({ text })}
              />
            ) : (
              <SettingsRow title={page?.title ?? ""} />
            )}
            {w.linking ? (
              <MenuPicker
                label={t`Link request`}
                value={draft.executionId ?? "none"}
                choices={wikiLinkOptions(requests.data).map((o) => ({
                  key: o.value,
                  label: o.label,
                }))}
                onChange={(v) => w.update({ executionId: v === "none" ? undefined : v })}
              />
            ) : (
              <SettingsRow title={t`Link request`} onPress={() => w.link(true)} />
            )}
          </SettingsGroup>
          {page && w.changed(page) ? (
            <SettingsGroup label={t`A newer version is available.`}>
              {draft.action === "edit" ? (
                w.reviewing ? (
                  <>
                    <SettingsRow title={page.title} detail={page.text} />
                    <SettingsRow title={t`Keep editing my draft`} onPress={() => w.rebase(page)} />
                  </>
                ) : (
                  <SettingsRow title={t`Review latest`} onPress={() => w.showLatest(true)} />
                )
              ) : null}
            </SettingsGroup>
          ) : null}
        </>
      ) : read.pageId ? (
        page ? (
          <>
            <SettingsGroup>
              <SettingsRow title={t`Back`} onPress={w.back} />
              <SettingsRow title={page.title} detail={wikiByline(page)} />
              <SettingsRow title={page.text} />
              {link(page.executionId)}
              <SettingsRow
                title={page.version === page.current ? t`Edit` : t`Restore`}
                onPress={() => w.begin(page)}
                disabled={disabled}
              />
              <SettingsRow
                title={t`Add comment`}
                onPress={() => w.begin(page, true)}
                disabled={disabled}
              />
            </SettingsGroup>
            <SettingsGroup label={t`History`}>
              {page.entries.map((e) => (
                <Fragment key={e.id}>
                  <SettingsRow
                    title={e.comment ?? wikiByline(e)}
                    detail={e.comment ? wikiByline(e) : undefined}
                    onPress={
                      e.version && e.version !== page.version
                        ? () =>
                            w.view(page.pageId, e.version === page.current ? undefined : e.version!)
                        : undefined
                    }
                  />
                  {e.version !== page.version ? link(e.executionId) : null}
                </Fragment>
              ))}
              {page.next ? (
                <SettingsRow title={t`Older`} onPress={() => w.more(page.next)} />
              ) : null}
              {read.cursor ? <SettingsRow title={t`Latest`} onPress={() => w.more()} /> : null}
            </SettingsGroup>
          </>
        ) : article.isPending ? (
          <LoadingIndicator />
        ) : null
      ) : (
        <>
          <SettingsGroup>
            <SettingsInputRow
              accessibilityLabel={t`Search wiki`}
              placeholder={t`Search wiki`}
              returnKeyType="search"
              value={w.search}
              maxLength={200}
              onSubmitEditing={w.submit}
              onChangeText={w.setSearch}
            />
            <SettingsRow
              title={t`New page`}
              prominent
              disabled={disabled}
              onPress={() => w.begin()}
            />
          </SettingsGroup>
          {list.isPending ? (
            <LoadingIndicator />
          ) : (
            <SettingsGroup>
              {list.data?.pages.map((item) => (
                <SettingsRow
                  key={item.pageId}
                  title={item.title}
                  detail={wikiByline(item)}
                  chevron="right"
                  onPress={() => w.view(item.pageId)}
                />
              ))}
              {list.data && !list.data.pages.length ? (
                <SettingsRow title={t`No pages found`} />
              ) : null}
              {list.data?.next ? (
                <SettingsRow title={t`More`} onPress={() => w.setCursor(list.data?.next)} />
              ) : null}
              {w.searchInput.cursor ? (
                <SettingsRow title={t`Latest`} onPress={() => w.setCursor(undefined)} />
              ) : null}
            </SettingsGroup>
          )}
        </>
      )}
    </FormModalSheet>
  );
}
