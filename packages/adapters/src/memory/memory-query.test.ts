import { expect, it } from "vitest";
import { searchMemoryNotes, selectMemoryLines } from "./memory-query.js";

it("recalls a saved heading even when newer notes push it out of the inline window", () => {
  const home = "# Home: Berlin (saved 2026-08-01)";
  const content = [home, "Office: Lisbon (saved 2026-08-02)"].join("\n");
  expect(selectMemoryLines(content, "office", 40)).not.toContain(home);
  const results = searchMemoryNotes(
    [{ scope: "bot", path: "MEMORY.md", revision: 1, content }],
    "Berlin",
    (text) => text,
  );
  expect(results).toMatchObject([{ memory: home }]);
});
