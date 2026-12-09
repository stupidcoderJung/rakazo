import { expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { collectionTools } from "./run-tools-collections.js";

const fixtureSecret = "only-a-test-secret";

it.each([
  [
    "save_collection",
    { collection_id: "collection-1", records: [{ values: { label: [fixtureSecret] } }] },
  ],
  ["workspace_calendar", { action: "update", record_id: "record-1", notes: fixtureSecret }],
])("rejects secrets before making a database call with %s", async (name, args) => {
  const databaseAccess = vi.fn();
  const ctx = {
    deps: { prisma: new Proxy({}, { get: databaseAccess }) },
    run: { spaceId: "space-1", userId: "user-1" },
    bot: { id: "bot-1" },
    privateMemberUserId: null,
    secrets: [fixtureSecret],
  } as unknown as RunContext;
  const call = {
    args,
    finish: async (result: unknown) => result,
  } as unknown as ToolCall;

  const result = await collectionTools[name]!(ctx, call);

  expect(result).toMatchObject({ error: expect.any(String) });
  expect(JSON.stringify(result)).not.toContain(fixtureSecret);
  expect(databaseAccess).not.toHaveBeenCalled();
});
