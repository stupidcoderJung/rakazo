import { describe, expect, it } from "vitest";
import { showTeamLeadMenu } from "./account/me.js";
import {
  enabledWorkspaceApps,
  hasLab,
  resolveLabs,
  toggleStoredLab,
  WORKSPACE_APPS,
} from "./labs.js";

describe("labs helpers", () => {
  it("only looks for lead actions with teams enabled or a request to manage", () => {
    expect(showTeamLeadMenu(undefined)).toBe(false);
    expect(showTeamLeadMenu({ labs: [] })).toBe(false);
    expect(showTeamLeadMenu({ labs: [], hasOpenTeamRequests: true })).toBe(true);
    expect(showTeamLeadMenu({ labs: ["bot_teams"] })).toBe(true);
  });

  it("toggleStoredLab updates only the named feature while preserving unknown keys", () => {
    expect(toggleStoredLab(["future_mail", "brief_updates"], "board", true)).toEqual([
      "future_mail",
      "brief_updates",
      "board",
    ]);
    expect(toggleStoredLab(["future_mail", "board", "brief_updates"], "board", false)).toEqual([
      "future_mail",
      "brief_updates",
    ]);
    expect(toggleStoredLab(["board", "future_calendar"], "board", true)).toEqual([
      "future_calendar",
      "board",
    ]);
  });

  it("enabledWorkspaceApps returns enabled apps in fixed WORKSPACE_APPS order", () => {
    expect(enabledWorkspaceApps([])).toEqual([]);
    expect(enabledWorkspaceApps(["brief_updates"])).toEqual([]);
    expect(enabledWorkspaceApps(["board"])).toEqual([WORKSPACE_APPS[2]]);
    expect(enabledWorkspaceApps(["collections", "calendar", "board", "mail"])).toEqual([
      WORKSPACE_APPS[0],
      WORKSPACE_APPS[2],
    ]);
    expect(WORKSPACE_APPS.map((app) => app.id)).toEqual([
      "mail",
      "calendar",
      "board",
      "collections",
      "bot_teams",
    ]);
  });
});

it("keeps collections and calendar unavailable while account archives omit their data", () => {
  expect(resolveLabs(["collections", "mail"], ["calendar", "board"])).toEqual(["mail", "board"]);
  expect(hasLab(["collections"], "collections")).toBe(false);
  expect(hasLab(["calendar"], "calendar")).toBe(false);
});
