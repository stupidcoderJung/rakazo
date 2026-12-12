import { randomBytes } from "node:crypto";
import type { RepositoryOperation } from "@rakazo/contracts";
import { RepositoryRead, RepositoryWrite } from "@rakazo/contracts";
import { toolRequiresExplicitApproval } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { createRepositoryAdapter } from "./gitea.js";

const access = {
  server: "https://forge.example.test/teams",
  owner: "library",
  repository: "handbook",
  token: randomBytes(24).toString("hex"),
};
const resolveHostname = async () => [{ address: "203.0.113.10", family: 4 as const }];
const signal = new AbortController().signal;
const account = { login: "editor", id: 10 };
const repo = {
  id: 9,
  full_name: "library/handbook",
  has_wiki: true,
  permissions: { pull: true, push: true },
};
const page = {
  title: "Welcome",
  sub_url: "Welcome",
  content_base64: Buffer.from("준비").toString("base64"),
};
function responses(...responses: unknown[]) {
  const paths: string[] = [];
  const posted: string[] = [];
  const adapter = createRepositoryAdapter({
    resolveHostname,
    fetch: async (url, init) => {
      if (new Headers(init?.headers).get("authorization") !== `token ${access.token}`)
        throw Error("wrong account");
      paths.push(new URL(String(url)).pathname);
      if (init?.body) posted.push(String(init.body));
      const next = responses.shift();
      return next instanceof Response ? next : Response.json(next);
    },
  });
  return { adapter, paths, posted };
}
describe("repository contract", () => {
  it("reads a listed Korean page by its returned name without double encoding it", async () => {
    const title = "편집-팀 가이드";
    const name = `${title}.-`;
    const article = { ...page, title, sub_url: encodeURIComponent(name).replaceAll("%20", "+") };
    const { adapter, paths } = responses(account, repo, [article], account, repo, article);
    const binding = { ...access, subject: "10", project: "9", login: "editor" };
    const check = async () => {};
    const pages = await adapter.execute(
      binding,
      { action: "pages", accountVersion: 1 },
      signal,
      check,
    );
    expect(pages).toEqual([{ name, title }]);
    const read = RepositoryRead.parse({ action: "page", name, accountVersion: 1 });
    await expect(adapter.execute(binding, read, signal, check)).resolves.toEqual({
      name,
      title,
      text: "준비",
    });
    expect(paths.at(-1)).toBe(
      `/teams/api/v1/repos/library/handbook/wiki/page/${encodeURIComponent(name)}`,
    );
  });

  it("validates the account and permission for each pinned repository and rechecks access before sending", async () => {
    const note = { id: 5, body: "Reviewed" };
    const issue = { title: "Draft", number: 4, state: "open", body: "Text" };
    const cases: [RepositoryOperation, unknown, unknown][] = [
      [
        { action: "issues", accountVersion: 1 },
        [issue],
        [{ number: 4, title: "Draft", state: "open" }],
      ],
      [{ action: "issue", issue: 4, accountVersion: 1 }, issue, issue],
      [{ action: "comments", issue: 4, accountVersion: 1 }, [note], [note]],
      [{ action: "pages", accountVersion: 1 }, [page], [{ name: "Welcome", title: "Welcome" }]],
      [
        { action: "page", accountVersion: 1, name: "Welcome" },
        page,
        { name: "Welcome", title: "Welcome", text: "준비" },
      ],
      [
        { action: "publish", accountVersion: 1, name: "Welcome", text: "준비" },
        page,
        { name: "Welcome" },
      ],
      [{ action: "open", accountVersion: 1, title: "Draft", text: "Text" }, issue, { issue: 4 }],
      [{ action: "reply", accountVersion: 1, issue: 4, text: "Reviewed" }, note, { comment: 5 }],
    ];
    for (const [op, response, expected] of cases) {
      const check = vi.fn(async () => {});
      const { adapter, paths, posted } = responses(account, repo, account, repo, response);
      const binding = await adapter.verify(access, "edit", signal);
      expect(await adapter.execute(binding, op, signal, check)).toEqual(expected);
      expect(paths[0]).toBe("/teams/api/v1/user");
      expect(paths.at(-1)).toMatch(/^\/teams\/api\/v1\/repos\/library\/handbook\//);
      expect(posted).toHaveLength("text" in op ? 1 : 0);
      if (op.action === "publish")
        expect(JSON.parse(posted[0]!).content_base64).toBe(page.content_base64);
      expect(check).toHaveBeenCalledTimes(3);
    }
    expect(toolRequiresExplicitApproval("repository_write")).toBe(true);
  });
  it("rejects address changes, private destinations, missing rights, redirection and response echoes without exposing credentials", async () => {
    for (const server of [
      "http://forge.example.test",
      "https://127.0.0.1",
      "https://forge.example.test/?q=unused",
      "https://foo@forge.example.test",
    ]) {
      const { adapter, paths } = responses(account, repo);
      await expect(adapter.verify({ ...access, server }, "read", signal)).rejects.toThrow("Check");
      expect(paths).toEqual([]);
    }
    for (const data of [
      [Response.redirect("https://other.example.test")],
      [account, { ...repo, permissions: { pull: true, push: false } }],
      [{ ...account, login: access.token }, repo],
      [account, { ...repo, full_name: "library/another" }],
      [new Response(access.token, { status: 403 })],
    ])
      await expect(responses(...data).adapter.verify(access, "edit", signal)).rejects.toThrow(
        "Check",
      );
    const config = { ...access, subject: "10", project: "9", login: "editor" };
    for (const data of [
      [{ ...account, id: 22 }, repo],
      [account, { ...repo, id: 23 }],
      [account, { ...repo, has_wiki: false }],
      [account, repo, { ...page, content_base64: Buffer.from(access.token).toString("base64") }],
    ]) {
      const { adapter } = responses(...data);
      await expect(
        adapter.execute(
          config,
          { action: "page", accountVersion: 1, name: "Welcome" },
          signal,
          async () => {},
        ),
      ).rejects.toThrow("Check");
    }
    const { adapter, paths, posted } = responses(account, repo, page);
    await expect(
      adapter.execute(
        config,
        { action: "publish", accountVersion: 1, name: "Welcome", text: "unsafe" },
        signal,
        async () => {
          if (paths.length === 2) throw Error("Disconnected");
        },
      ),
    ).rejects.toThrow("Check");
    expect(posted).toHaveLength(0);
    for (const name of ["..", "path/secret", "%2f", "p?t", "p#t"]) {
      expect(RepositoryRead.safeParse({ action: "page", name, accountVersion: 1 }).success).toBe(
        false,
      );
    }
    expect(
      RepositoryWrite.safeParse({
        action: "reply",
        issue: 1,
        text: "Hi",
        botId: "another",
        accountVersion: 1,
      }).success,
    ).toBe(false);
  });
});
