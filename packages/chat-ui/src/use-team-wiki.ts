import type { WikiPage, WikiRead, WikiWrite } from "@rakazo/contracts";
import { WikiWrite as writeSchema } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { useState } from "react";

export function useTeamWiki(pageId = "") {
  const [search, setSearch] = useState("");
  const [query, apply] = useState("");
  const [cursor, setCursor] = useState<string>();
  const [read, open] = useState<WikiRead>({ pageId });
  const [draft, edit] = useState<WikiWrite>();
  const [reviewing, showLatest] = useState(false);
  const [linking, link] = useState(false);
  function view(pageId = "", version?: number) {
    open({ pageId, version });
    edit(undefined);
    showLatest(false);
    link(false);
  }
  function begin(page?: WikiPage, comment = false) {
    const clientNonce = newClientId();
    if (!page) return edit({ action: "create", clientNonce, title: "", text: "" });
    const { pageId, version, text, title } = page;
    if (comment) return edit({ action: "comment", clientNonce, pageId, text: "" });
    if (page.current !== version)
      return edit({ action: "restore", clientNonce, pageId, version: page.current, from: version });
    edit({
      action: "edit",
      clientNonce,
      pageId,
      version,
      title,
      text,
      executionId: page.executionId,
    });
    link(!!page.executionId);
  }
  const changed = (page: WikiPage) => draft && "version" in draft && draft.version !== page.current;
  function rebase(page: WikiPage) {
    if (draft?.action === "edit" && reviewing && page.current === page.version) {
      edit({ ...draft, version: page.current, clientNonce: newClientId() });
      showLatest(false);
    }
  }
  function update(change: { title?: string; text?: string; executionId?: string }) {
    if (draft) edit({ ...draft, ...change });
  }
  return {
    search,
    setSearch,
    searchInput: { query, cursor },
    submit: () => {
      setCursor(undefined);
      apply(search.trim());
    },
    setCursor,
    read,
    view,
    begin,
    editing: !!draft,
    draft,
    linking,
    link,
    update,
    changed,
    reviewing,
    showLatest,
    rebase,
    valid: writeSchema.safeParse(draft).success,
    more: (cursor?: string) => open({ ...read, cursor }),
    cancel: () => view(read.pageId, read.version),
    back: () => view(read.version ? read.pageId : ""),
    saved: ({ pageId }: { pageId: string }) => view(pageId),
  };
}
