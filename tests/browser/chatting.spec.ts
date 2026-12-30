/** The conversation on the screen, from the first message on, against the built files and the API in memory. */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import type { PageOptions } from "./harness.ts";
import { chat, visit } from "./harness.ts";

/** Opens the chat and has one message answered: "Hello" and "Hi! How can we help?". */
const talk = async (page: Page, options: PageOptions = {}) => {
  const visited = await visit(page, options);
  const parts = chat(page);
  await parts.launcher.click();
  await parts.field.fill("Hello");
  await parts.field.press("Enter");
  await expect(parts.sent).toContainText("Sent");
  const { api } = visited.network;
  await expect.poll(() => api.lead.sockets.size).toBe(1);
  api.say(api.lead, "Hi! How can we help?");
  await expect(parts.received).toHaveText("Hi! How can we help?");
  return { ...visited, ...parts, api };
};

test("smoke", async ({ page }) => {
  const { api, errors } = await talk(page);
  await page.waitForTimeout(500);
  await page.screenshot({ path: "/tmp/w2ui-smoke.png" });
  expect(errors).toEqual([]);
  expect(api.violations).toEqual([]);
});
