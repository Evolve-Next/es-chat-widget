/** Several tabs of one browser, reloads, and answers that get lost, on the screen. */
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import type { PageOptions } from "./harness.ts";
import { chat, newNetwork, SITE, startChat, visit } from "./harness.ts";
import type { Network } from "./network.ts";

const tab = async (
  context: BrowserContext,
  network: Network,
  business: Pick<PageOptions, "widgetKey" | "scope"> = {},
) => {
  const page = await context.newPage();
  const { errors } = await visit(page, { network, ...business });
  return { page, errors, ...chat(page) };
};
const write = async (page: Page, text: string) => {
  await chat(page).field.fill(text);
  await chat(page).field.press("Enter");
};

test("two tabs send at the same moment, the first answer is lost, and a reload: one Lead, two messages", async ({
  context,
}) => {
  const network = newNetwork();
  const { api } = network;
  const [one, two] = [await tab(context, network), await tab(context, network)];
  for (const { launcher } of [one, two]) await launcher.click();
  network.lose("response", "POST /conversations");
  await Promise.all([write(one.page, "From one"), write(two.page, "From two")]);
  await expect.poll(() => api.leads.length).toBe(1);
  await one.page.reload();
  await one.launcher.click();
  for (const { sent } of [one, two]) {
    await expect(sent).toHaveCount(2, { timeout: 20_000 });
    for (const text of ["From one", "From two"]) await expect(sent.filter({ hasText: text })).toContainText("Sent");
  }
  expect(api.lead.messages).toHaveLength(2);
  expect(api.violations).toEqual([]);
  expect([...one.errors, ...two.errors]).toEqual([]);
});

test("a reload while the answer is on its way: the message is there once, and was not sent twice", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { field, sent, launcher } = await startChat(page, network);
  network.lose("response", "POST /messages");
  await field.fill("Did this arrive?");
  await field.press("Enter");
  await expect.poll(() => api.lead.messages.length).toBe(2);
  await page.reload();
  await launcher.click();
  await expect(sent).toHaveCount(2);
  await expect(sent.last()).toContainText("Sent");
  await page.waitForTimeout(1500);
  await expect(sent).toHaveCount(2);
  expect(api.lead.messages).toHaveLength(2);
});

test("socket, then HTTP, then the socket again: every message once, on both sides", async ({ page }) => {
  // What it waits for below can take longer than the 30 seconds of the others
  test.setTimeout(60_000);
  const { network } = await visit(page);
  const { api } = network;
  const { message, field, received } = await startChat(page, network);
  const say = async (text: string) => {
    await field.fill(text);
    await field.press("Enter");
  };
  api.say(api.lead, "Over the socket");
  await expect(received).toHaveCount(1);
  network.socketsWork = false;
  network.breakSockets();
  await say("Without a socket");
  await expect.poll(() => api.lead.messages.length).toBe(3);
  api.say(api.lead, "Asked for");
  await expect(received).toHaveCount(2, { timeout: 15_000 });
  network.lose("response", "POST /messages");
  await say("Answer lost");
  await expect.poll(() => api.lead.messages.length).toBe(5);
  network.socketsWork = true;
  await expect.poll(() => api.lead.sockets.size, { timeout: 20_000 }).toBe(1);
  api.say(api.lead, "Live again");
  await expect(received).toHaveCount(3);
  await page.waitForTimeout(500);
  await expect(message.locator(".bubble")).toHaveText([
    "Hello",
    "Over the socket",
    "Without a socket",
    "Asked for",
    "Answer lost",
    "Live again",
  ]);
  expect(api.lead.messages).toHaveLength(6);
  expect(api.violations).toEqual([]);
});

test("reading in one tab clears the badge in the other", async ({ context }) => {
  const network = newNetwork();
  const { api } = network;
  const one = await tab(context, network);
  await startChat(one.page, network);
  await one.close.click();
  const two = await tab(context, network);
  api.say(api.lead, "News");
  // A tab that comes into view asks at once
  for (const { page } of [one, two]) await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  // At most every five seconds
  for (const { badge } of [one, two]) await expect(badge).toHaveText("1", { timeout: 10_000 });
  await two.launcher.click();
  await expect(two.received).toHaveText("News");
  await expect(one.badge).toBeHidden();
});

test("a reset in a second tab clears the first one, and its field too", async ({ context }) => {
  const network = newNetwork();
  const { api } = network;
  const one = await tab(context, network);
  await startChat(one.page, network);
  const two = await tab(context, network);
  await two.launcher.click();
  await expect(two.message).toHaveCount(1);
  await one.field.fill("half a sen");
  await two.menuButton.click();
  await two.menu.getByRole("menuitem", { name: "Start new chat" }).click();
  await two.host.getByRole("button", { name: "Start new chat" }).click();
  for (const { message, starters } of [one, two]) {
    await expect(message).toHaveCount(0);
    await expect(starters).toHaveCount(4);
  }
  for (const { field } of [one, two]) await expect(field).toHaveValue("");
  await expect.poll(() => api.lead.over).toBe("CONVERSATION_REVOKED");
  api.leads[0]!.over = null;
  // A late word of the old chat reaches nobody
  api.say(api.leads[0]!, "Too late");
  await one.page.waitForTimeout(300);
  for (const { message } of [one, two]) await expect(message).toHaveCount(0);
  await write(one.page, "A new start");
  await expect(two.sent).toContainText("A new start");
  // The other tab shows it already while it is on its way
  await expect.poll(() => api.leads.length).toBe(2);
  await expect(two.sent).toContainText("Sent");
  expect(api.leads).toHaveLength(2);
});

test("a reset empties the field: here, in a minimised tab, and for a text that the last chat left over", async ({
  context,
}) => {
  const network = newNetwork();
  const { api } = network;
  const [one, two] = [await tab(context, network), await tab(context, network)];
  await startChat(one.page, network);
  const startNew = async () => {
    await one.menuButton.click();
    await one.menu.getByRole("menuitem", { name: "Start new chat" }).click();
    await one.host.getByRole("button", { name: "Start new chat" }).click();
  };
  await two.launcher.click();
  await expect(two.message).toHaveCount(1);
  await two.field.fill("in the other tab");
  await two.close.click();
  await one.field.fill("half a sen");
  await startNew();
  await expect(one.starters).toHaveCount(4);
  await expect(one.field).toHaveValue("");
  await two.launcher.click();
  await expect(two.field).toHaveValue("");

  // Without a reset a draft stays, also when the API ends the chat
  await write(one.page, "Again");
  await expect.poll(() => api.leads[1]?.sockets.size).toBe(2);
  await one.field.fill("still here");
  api.end(api.leads[1]!, "CONVERSATION_EXPIRED");
  await expect(one.message).toHaveCount(0);
  await expect(one.field).toHaveValue("still here");
});

test("a reset in one tab starts the other one anew too, also while it asks about an earlier chat", async ({
  context,
}) => {
  const network = newNetwork();
  const { api } = network;
  const [one, two] = [await tab(context, network), await tab(context, network)];
  await startChat(one.page, network);
  await two.launcher.click();
  await expect(two.message).toHaveCount(1);
  network.lose("request", "POST /messages", 50);
  await write(two.page, "not sent");
  await expect(two.sent).toHaveCount(2);
  await two.page.waitForTimeout(300);
  api.end(api.lead, "CONVERSATION_EXPIRED");
  const draft = two.host.locator(".draft");
  await expect(draft).toHaveText("not sent");
  await one.host.locator(".ended").getByRole("button", { name: "Start new chat" }).click();
  await write(one.page, "A new start");
  await expect.poll(() => api.leads.length).toBe(2);
  await expect(one.sent).toContainText("Sent");
  await expect(two.message).toHaveCount(1);
  await expect(draft).toHaveText("not sent");
  await one.menuButton.click();
  await one.menu.getByRole("menuitem", { name: "Start new chat" }).click();
  await one.host.getByRole("button", { name: "Start new chat" }).click();
  await expect(two.message).toHaveCount(0);
  await expect(draft).toHaveCount(0);
  await expect(two.field).toHaveValue("");
});

test("a reset in one tab, and the API tells the other one before storage does: it starts anew all the same", async ({
  context,
}) => {
  // As in a browser with a process for each tab, under load: this tab reads what was there when `lag` was called
  await context.addInitScript(() => {
    const { getItem, key } = Storage.prototype;
    const length = Object.getOwnPropertyDescriptor(Storage.prototype, "length")!.get!;
    let old: [string, string][] | null = null;
    Storage.prototype.getItem = function (name) {
      return old ? (old.find(([key]) => key === name)?.[1] ?? null) : getItem.call(this, name);
    };
    Storage.prototype.key = function (index) {
      return old ? (old[index]?.[0] ?? null) : key.call(this, index);
    };
    Object.defineProperty(Storage.prototype, "length", {
      get(this: Storage) {
        return old ? old.length : (length.call(this) as number);
      },
    });
    const late: (string | null)[] = [];
    addEventListener("storage", (event) => {
      if (!old) return;
      event.stopImmediatePropagation();
      late.push(event.key);
    });
    Object.assign(window, {
      lag: () => (old = Object.entries(localStorage)),
      catchUp: () => {
        old = null;
        for (const key of late) dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
      },
    });
  });
  const network = newNetwork();
  const { api } = network;
  const [one, two] = [await tab(context, network), await tab(context, network)];
  await startChat(one.page, network);
  await two.launcher.click();
  await expect(two.message).toHaveCount(1);
  await expect.poll(() => api.lead.sockets.size).toBe(2);
  await two.field.fill("half a sen");
  await two.page.evaluate(() => (window as unknown as { lag(): void }).lag());
  await one.menuButton.click();
  await one.menu.getByRole("menuitem", { name: "Start new chat" }).click();
  await one.host.getByRole("button", { name: "Start new chat" }).click();
  await expect.poll(() => api.lead.over).toBe("CONVERSATION_REVOKED");
  await two.page.waitForTimeout(400);
  await two.page.evaluate(() => (window as unknown as { catchUp(): void }).catchUp());
  await expect(two.message).toHaveCount(0);
  await expect(two.field).toHaveValue("");
  await expect(two.starters).toHaveCount(4);
  await two.page.waitForTimeout(1200);
  await expect(two.host.locator(".ended")).toHaveCount(0);
});

test("a new widget key of the same business: the conversation goes on", async ({ context }) => {
  const network = newNetwork();
  const { api } = network;
  const before = await tab(context, network, { scope: "biz_acme" });
  await startChat(before.page, network);
  api.say(api.lead, "Hi!");
  await expect(before.received).toHaveText("Hi!");
  await before.page.close();
  // The old key is worth nothing from here on
  api.business.keys = ["wc_regenerated"];
  const after = await tab(context, network, { scope: "biz_acme", widgetKey: "wc_regenerated" });
  await after.launcher.click();
  await expect(after.sent).toContainText("Hello");
  await expect(after.received).toHaveText("Hi!");
  await write(after.page, "Still me");
  await expect(after.sent.last()).toContainText("Sent");
  expect(api.lead.messages).toHaveLength(3);
  expect(api.violations).toEqual([]);
  expect(after.errors).toEqual([]);
});

test("two businesses on one website: neither sees, uses or resets the other's conversation", async ({ context }) => {
  const network = newNetwork();
  const { api } = network;
  api.addBusiness(["wc_other"], [new URL(SITE).origin]);
  const acme = await tab(context, network, { scope: "biz_acme" });
  await startChat(acme.page, network);
  const secret = api.requests.find(({ path }) => path.endsWith("/conversations"))!.headers.authorization;
  const other = await tab(context, network, { scope: "biz_other", widgetKey: "wc_other" });
  api.say(api.lead, "Only for you");
  await expect(acme.received).toHaveText("Only for you");
  await other.launcher.click();
  await expect(other.starters).toHaveCount(4);
  await expect(other.message).toHaveCount(0);

  await write(other.page, "Hello, other one");
  await expect(other.sent).toContainText("Sent");
  expect(api.leads.map(({ messages }) => messages.length)).toEqual([2, 1]);
  await expect(acme.message).toHaveCount(2);
  await other.menuButton.click();
  await other.menu.getByRole("menuitem", { name: "Start new chat" }).click();
  await other.host.getByRole("button", { name: "Start new chat" }).click();
  await expect.poll(() => api.leads[1]!.over).toBe("CONVERSATION_REVOKED");
  expect(api.leads[0]!.over).toBeNull();
  await acme.page.reload();
  await acme.launcher.click();
  await expect(acme.message).toHaveCount(2);

  const sent = (key: string) => api.requests.filter(({ headers }) => headers["x-widget-key"] === key);
  expect(secret).toMatch(/^Bearer /);
  expect(sent("wc_other").length).toBeGreaterThan(0);
  expect(sent("wc_other").filter(({ headers }) => headers.authorization === secret)).toEqual([]);
  expect(api.violations).toEqual([]);
  expect([...acme.errors, ...other.errors]).toEqual([]);
});
