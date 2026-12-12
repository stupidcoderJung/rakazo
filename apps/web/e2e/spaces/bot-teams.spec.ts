import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  createNamedBot,
  openUserSettings,
  signup,
} from "../helpers/helpers";

test("turns on bot teams independently and saves a lead and teammate", async ({
  page,
}, testInfo) => {
  const leadReads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/rpc/botTeams/lead") leadReads.push(request.url());
  });
  await signup(page, `bot-team-${Date.now()}@rakazo.test`, "password12", "Team test");
  await completeOnboarding(page);
  await createNamedBot(page, "Writer");
  await page.getByTestId("user-menu-trigger").click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = await openUserSettings(page, "labs");
  const toggle = settings.getByTestId("lab-bot_teams-toggle");
  await expect(toggle).not.toBeChecked();
  expect(leadReads).toHaveLength(0);
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeEnabled();
  const board = settings.getByTestId("lab-board-toggle");
  if (!(await board.isChecked())) await board.click();
  await expect(board).toBeChecked();
  await expect(board).toBeEnabled();
  await settings.getByRole("button", { name: "Close user settings" }).click();
  await page.getByTestId("app-rail").getByRole("link", { name: "Bot teams" }).click();
  await page.getByRole("button", { name: "Bot access" }).click();
  const account = page.getByRole("dialog");
  await account.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(account.getByRole("button", { name: "Replace token" })).toBeVisible();
  await account.getByText("History", { exact: true }).click();
  await expect(account.getByText(/Connected · Read only/)).toBeVisible();
  await captureScreenshot(page, testInfo, "bot-team-access");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Wiki", exact: true }).click();
  const wiki = page.getByRole("dialog");
  await wiki.getByRole("button", { name: "New page" }).click();
  await wiki.getByLabel("Title", { exact: true }).fill("Publishing guide");
  await wiki.getByLabel("Page content").fill("Drafts are due on Friday.");
  await wiki.getByRole("button", { name: "Save", exact: true }).click();
  await expect(wiki.getByText("Drafts are due on Friday.")).toBeVisible();
  await captureScreenshot(page, testInfo, "bot-team-wiki");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New team" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Team name").fill("Editorial");
  await dialog.getByRole("combobox", { name: "Lead bot" }).click();
  await page.getByRole("option", { name: "Chief", exact: true }).click();
  const create = dialog.getByRole("button", { name: "Create", exact: true });
  await expect(create).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "Writer" }).click();
  await dialog.getByLabel("Role for Writer").fill("Write the newsletter");
  await captureScreenshot(page, testInfo, "bot-team-editor");
  await create.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByRole("button", { name: /Editorial.*Chief/ })).toBeVisible();
  await captureScreenshot(page, testInfo, "bot-teams");
  await page.getByRole("button", { name: /Editorial.*Chief/ }).click();
  await page.getByRole("button", { name: "Edit team" }).click();
  await dialog.getByRole("button", { name: "Save as template" }).click();
  await dialog.getByLabel("Template name").fill("Newsroom");
  await expect(dialog.getByText(/Write the newsletter/)).toBeVisible();
  await captureScreenshot(page, testInfo, "bot-team-template");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  const workflow = page.getByRole("button", { name: "Workflow", exact: true });
  await workflow.click();
  await dialog.getByRole("button", { name: "Add task" }).click();
  await dialog.getByRole("combobox", { name: "Assignee" }).click();
  await page.getByRole("option", { name: /Writer/ }).click();
  await dialog.getByLabel("Instructions").fill("Draft the newsletter");
  await dialog.getByLabel("Deliverable").fill("First draft");
  await captureScreenshot(page, testInfo, "bot-team-workflow");
  await dialog.getByRole("button", { name: "Save draft" }).click();
  await expect(dialog).toBeHidden();
  await workflow.click();
  await expect(dialog.getByLabel("Deliverable")).toHaveValue("First draft");
  await page.keyboard.press("Escape");
  await page
    .getByLabel("Team request")
    .fill("Message the bot named Writer saying draft the newsletter");
  await page.getByText("Board ticket", { exact: true }).click();
  await page.getByRole("combobox", { name: "Board ticket" }).click();
  await page.getByRole("option", { name: "New ticket" }).click();
  await page.getByLabel("Public ticket title").fill("Newsletter");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const flow = page.getByRole("region", { name: "Task graph" });
  await expect(flow.getByText("Review", { exact: true })).toBeVisible({ timeout: 30000 });
  await flow.getByRole("button", { name: /Writer.*draft the newsletter/ }).click();
  await captureScreenshot(page, testInfo, "bot-team-flow");
  await flow.getByRole("button", { name: "Messages to Writer from Chief" }).click();
  await expect(page.getByRole("heading", { name: "Chief → Writer" })).toBeVisible();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Fit to view" }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page.getByRole("button", { name: "Graph", exact: true })).toBeVisible();
  await page.reload();
  await expect(flow.getByText("Review", { exact: true })).toBeVisible();
  await flow
    .getByRole("button", { name: /Chief.*Review/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Request history", exact: true }).click();
  await dialog.getByText("Editorial v1").click();
  await expect(dialog.getByText("Write the newsletter", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "bot-team-history");
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Open chat" }).click();
  await page.getByRole("button", { name: "Team requests", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Ask Editorial" })).toBeVisible();
  await captureScreenshot(page, testInfo, "bot-team-lead");
  await page.getByRole("menuitem", { name: "Ask Editorial" }).click();
  await expect(page.getByLabel("Team request")).toBeVisible();
  await page.goto("/app/board");
  await page.getByText("Newsletter", { exact: true }).first().click();
  await expect(dialog.getByRole("combobox", { name: "Status" })).toBeDisabled();
  await captureScreenshot(page, testInfo, "bot-team-ticket");
  await dialog.getByRole("link", { name: "Team request" }).click();
  await expect(flow).toBeVisible();
});
