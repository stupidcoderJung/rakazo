import type { Prisma } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { saveMemberMcpAssignments } from "./mcp-assignment-write.js";

it("requires the requested member's assignment when the database skipped an insert", async () => {
  const key = { spaceId: "space", userId: "member", botId: "bot", serverId: "server" };
  const findMany = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ ...key, id: "own" }]);
  const tx = {
    botMcpServer: { createManyAndReturn: vi.fn().mockResolvedValue([]), findMany },
  } as unknown as Prisma.TransactionClient;
  await expect(saveMemberMcpAssignments(tx, [key])).rejects.toMatchObject({ kind: "CONFLICT" });
  expect(findMany).toHaveBeenCalledWith({ where: { OR: [key] } });
  await expect(saveMemberMcpAssignments(tx, [key])).resolves.toEqual([{ ...key, id: "own" }]);
});
