/** Choices, dates, ratings, links and reactions on the screen, against the built files and the API in memory. */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { chat, focused, newNetwork, startChat, visit } from "./harness.ts";
import { LINK, PROMPTS } from "./samples.ts";

const start = async (page: Page, network = newNetwork()) => {
  const { errors } = await visit(page, { network });
  const { api } = network;
  const parts = await startChat(page, network);
  return {
    ...parts,
    api,
    network,
    chooser: parts.host.locator(".chooser"),
    answers: () => api.lead.messages.filter(({ sender, type }) => sender === "visitor" && type === "interactive"),
    finish() {
      expect(errors).toEqual([]);
      expect(api.violations).toEqual([]);
    },
  };
};

for (const [kind, title, reply] of [
  ["buttons", "Basic", "button_reply"],
  ["csat", "Good", "csat_reply"],
] as const) {
  test(`${kind}: one answer, by keyboard, marked for good, and typing goes on`, async ({ page }) => {
    const { api, received, sent, field, answers, finish } = await start(page);
    const prompt = api.say(api.lead, PROMPTS[kind]);
    const options = received.locator(".option");
    await expect(options).toHaveCount(kind === "csat" ? 5 : 3);
    const choice = received.getByRole("button", { name: title });
    await choice.focus();
    await page.keyboard.press("Enter");
    await expect(sent.last()).toContainText(title);
    await expect(received.locator(".option.chosen")).toHaveText(`${title} (chosen)`);
    // Focus stays, although nothing can be chosen any more
    await expect(received.locator(".option.chosen")).toBeFocused();
    for (const option of await options.all()) {
      await expect(option).toHaveAttribute("aria-disabled", "true");
      await option.click({ force: true });
    }
    await expect(sent.last()).toContainText("Sent");
    expect(answers()).toHaveLength(1);
    expect(answers()[0]).toMatchObject({
      reply_to: prompt.id,
      interactive: { type: reply, [reply]: { id: `opt_${title.toLowerCase()}_1` } },
    });
    await field.fill("One more question");
    await field.press("Enter");
    await expect(sent.last()).toContainText("One more question");
    await page.reload();
    await chat(page).launcher.click();
    await expect(received.locator(".option.chosen")).toHaveText(`${title} (chosen)`);
    finish();
  });
}

test("a list: sections and rows over the chat, all by keyboard", async ({ page }) => {
  const { api, received, chooser, dialog, sent, answers, finish } = await start(page);
  api.say(api.lead, PROMPTS.list);
  const opener = received.getByRole("button", { name: "Departments" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(chooser.getByRole("heading")).toHaveText(["Departments", "Before you buy", "After you bought"]);
  await expect(chooser.locator(".row")).toHaveText(["SalesPlans and pricing", "Demo", "Support", "Returns"]);
  expect(await focused(page)).toBe("SalesPlans and pricing");
  await page.keyboard.press("Escape");
  await expect(chooser).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  for (let index = 0; index < 2; index++) await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Support");
  await page.keyboard.press("Enter");
  await expect(sent.last()).toContainText("Support");
  await expect(received.locator(".option.chosen")).toHaveText("Support (chosen)");
  await opener.click({ force: true });
  await expect(chooser).toBeHidden();
  expect(answers()).toHaveLength(1);
  finish();
});

test("a date: only the offered days, also with the arrow keys and into the next month", async ({ page }) => {
  const { api, received, chooser, sent, answers, finish } = await start(page);
  api.say(api.lead, PROMPTS.date);
  await received.getByRole("button", { name: "Choose a date" }).click();
  await expect(chooser.locator(".month")).toHaveText("January 2027");
  await expect(chooser.locator(".day")).toHaveText(["7", "8", "15"]);
  expect(await focused(page)).toBe("7, Date 07/01/2027");
  await page.keyboard.press("ArrowDown");
  await expect(chooser.getByRole("button", { name: "15, Date 15/01/2027" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(chooser.locator(".month")).toHaveText("February 2027");
  await chooser.getByRole("button", { name: "Previous month" }).click();
  // A day that is not offered is no button
  await chooser.getByRole("gridcell", { name: "9", exact: true }).click({ force: true });
  await expect(chooser).toBeVisible();
  await chooser.getByRole("button", { name: "8, Date 08/01/2027" }).click();
  await expect(sent.last()).toContainText("Date 08/01/2027");
  await expect(received.locator(".option.chosen")).toHaveText("Date 08/01/2027 (chosen)");
  expect(answers()[0]).toMatchObject({ interactive: { date_reply: { id: "opt_20270108" } } });
  finish();
});

for (const [name, key] of [
  ["last", "Next month"],
  ["first", "Previous month"],
]) {
  test(`calendar: focus stays in the dialog at the ${name} month, and Escape still closes it`, async ({ page }) => {
    const { api, received, host } = await start(page);
    api.say(api.lead, PROMPTS.date);
    await received.getByRole("button", { name: "Choose a date" }).click();
    const button = host.locator(".chooser").getByRole("button", { name: key });
    if (key === "Previous month") await host.locator(".chooser").getByRole("button", { name: "Next month" }).click();
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(host.locator(".month")).toHaveText(key === "Next month" ? "February 2027" : "January 2027");
    // Two frames: the browser takes focus away from what became invisible when it draws
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect.soft(await focused(page)).not.toBeNull();
    await page.keyboard.press("Escape");
    await expect(host.locator(".chooser")).toBeHidden({ timeout: 2000 });
  });
}

for (const [name, prompt, opener] of [
  ["list", PROMPTS.list, "Departments"],
  ["calendar", PROMPTS.date, "Choose a date"],
] as const) {
  test(`${name}: Tab goes around inside, in both directions`, async ({ page }) => {
    const { api, received, chooser, finish } = await start(page);
    api.say(api.lead, prompt);
    await received.getByRole("button", { name: opener }).click();
    await expect(chooser).toBeVisible();
    for (const key of ["Tab", "Shift+Tab"]) {
      const first = await focused(page);
      const seen: (string | null)[] = [];
      do {
        await page.keyboard.press(key);
        seen.push(await focused(page));
        expect(
          await chooser.evaluate((element) => element.contains((element.getRootNode() as ShadowRoot).activeElement)),
        ).toBe(true);
      } while (seen.at(-1) !== first && seen.length < 10);
      expect(seen.at(-1)).toBe(first);
      expect(seen).toContain("Close");
    }
    finish();
  });
}

test("right to left: the arrow keys follow the emoji on the screen", async ({ page }) => {
  const { network } = await visit(page, { settings: "arabic", html: { attributes: 'dir="rtl"' } });
  const { host } = await startChat(page, network);
  network.api.say(network.api.lead, "Hi!");
  await host.getByRole("button", { name: "React" }).click();
  const at = async () => (await host.locator(".emoji:focus").boundingBox())!.x;
  const first = await at();
  await page.keyboard.press("ArrowLeft");
  await expect(host.getByRole("button", { name: "Heart" })).toBeFocused();
  expect(await at()).toBeLessThan(first);
  await page.keyboard.press("ArrowRight");
  await expect(host.getByRole("button", { name: "Thumbs up" })).toBeFocused();
});

test("two tabs choose: the first answer wins, the other one hears that it was too late", async ({ context }) => {
  const network = newNetwork();
  const { api } = network;
  const [one, two] = [await context.newPage(), await context.newPage()];
  const first = await start(one, network);
  await visit(two, { network });
  const second = chat(two);
  await second.launcher.click();
  api.say(api.lead, PROMPTS.buttons);
  await expect(second.received.getByRole("button", { name: "Basic" })).toBeVisible();
  // The choice of the second tab is on its way while the first one gets through
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await two.route(/\/webchat\/messages$/, async (route) => {
    if (route.request().method() === "POST") await held;
    await route.fallback();
  });
  await second.received.getByRole("button", { name: "Basic" }).click();
  await first.received.getByRole("button", { name: "Pro" }).click();
  await expect(first.sent.last()).toContainText("Sent");
  release();
  for (const { received } of [first, second]) {
    await expect(received.locator(".option.chosen")).toHaveText("Pro (chosen)");
    await expect(received.locator(".option[aria-disabled=true]")).toHaveCount(3);
  }
  await expect(second.received).toContainText("This option is no longer available. Please use the latest options.");
  await expect(first.received).not.toContainText("no longer available");
  expect(first.answers()).toHaveLength(1);
  first.finish();
});

test("a list that is open when another tab answers closes", async ({ context }) => {
  const network = newNetwork();
  const { api } = network;
  const [one, two] = [await context.newPage(), await context.newPage()];
  const first = await start(one, network);
  await visit(two, { network });
  const second = chat(two);
  await second.launcher.click();
  api.say(api.lead, PROMPTS.list);
  for (const { received } of [first, second]) await received.getByRole("button", { name: "Departments" }).click();
  await first.chooser.getByRole("button", { name: "Demo" }).click();
  await expect(second.host.locator(".chooser")).toBeHidden();
  await expect(second.received.locator(".option.chosen")).toHaveText("Demo (chosen)");
  await expect(second.received.getByRole("button", { name: "Departments" })).toBeFocused();
  first.finish();
});

test("a choice without a connection waits, and a typed answer is a text", async ({ page }) => {
  const { api, received, network, field, sent, answers, finish } = await start(page);
  api.say(api.lead, PROMPTS.buttons);
  await field.fill("Pro");
  await field.press("Enter");
  await expect(sent.last()).toContainText("Sent");
  expect(answers()).toEqual([]);
  await expect(received.getByRole("button", { name: "Pro" })).toHaveAttribute("aria-disabled", "false");
  network.lose("response", "POST /messages");
  await received.getByRole("button", { name: "Pro" }).click();
  await expect(received.locator(".option.chosen")).toHaveText("Pro (chosen)");
  await expect(sent.last()).toContainText("Sent", { timeout: 15_000 });
  expect(answers()).toHaveLength(1);
  finish();
});

test("a link button opens in a new tab, again and again, and tells nobody", async ({ page, context }) => {
  const { api, received, finish } = await start(page);
  api.say(api.lead, LINK);
  await context.route("https://example.com/**", (route) => route.fulfill({ body: "Plans" }));
  const link = received.getByRole("link", { name: "View plans (opens in a new tab)" });
  const before = api.lead.messages.length;
  for (let index = 0; index < 2; index++) {
    const opened = context.waitForEvent("page");
    await link.click();
    const other = await opened;
    expect(await other.evaluate(() => window.opener)).toBeNull();
    await other.close();
  }
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(api.lead.messages).toHaveLength(before);
  finish();
});

test("header and footer of a question and of a link, with HTML as text", async ({ page }) => {
  const { api, received, finish } = await start(page);
  const words = { header: { text: "Spring *offer* <b>1</b>" }, footer: { text: "Prices without tax" } };
  for (const message of [...Object.values(PROMPTS), LINK]) {
    api.say(api.lead, { ...message, interactive: { ...message.interactive, ...words } });
  }
  await expect(received).toHaveCount(5);
  for (const bubble of await received.all()) {
    await expect(bubble.locator(".prompt-header")).toHaveText("Spring offer <b>1</b>");
    await expect(bubble.locator(".prompt-header strong")).toHaveText("offer");
    await expect(bubble.locator(".prompt-footer")).toHaveText("Prices without tax");
  }
  finish();
});

test("reactions: add, replace and remove by keyboard, beside the one of the business", async ({ page }) => {
  const { api, host, message, finish } = await start(page);
  const theirs = api.say(api.lead, "Your order is on its way");
  const row = message.filter({ hasText: "on its way" });
  const reactions = () => api.lead.messages.find(({ id }) => id === theirs.id)!.reactions ?? [];
  await expect(host.getByRole("button", { name: "React" })).toHaveCount(1);
  const opener = row.getByRole("button", { name: "React" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(row.getByRole("button", { name: "Thumbs up" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(opener).toBeFocused();
  await expect(row.locator(".reaction")).toContainText("❤️");
  await expect.poll(reactions).toEqual([{ sender: "visitor", emoji: "❤️" }]);
  await opener.click();
  await expect(row.getByRole("button", { name: "Heart" })).toHaveAttribute("aria-pressed", "true");
  await row.getByRole("button", { name: "Thumbs up" }).click();
  await expect.poll(reactions).toEqual([{ sender: "visitor", emoji: "👍" }]);
  await opener.click();
  await row.getByRole("button", { name: "Thumbs up" }).click();
  await expect.poll(reactions).toEqual([]);
  await expect(row.locator(".reaction")).toHaveCount(0);
  // Another click in the chat closes the choice, Escape too, and the chat stays
  await opener.click();
  await page.keyboard.press("Escape");
  await expect(host.locator(".emojis")).toHaveCount(0);
  await expect(host.getByRole("dialog")).toBeVisible();
  await opener.click();
  await host.locator(".conversation").click({ position: { x: 5, y: 5 } });
  await expect(host.locator(".emojis")).toHaveCount(0);
  await expect(message).toHaveCount(2);
  finish();
});

test("a reaction that was refused says so", async ({ page }) => {
  const { api, message, finish } = await start(page);
  api.say(api.lead, "Your order is on its way");
  const row = message.filter({ hasText: "on its way" });
  api.refuseNext("POST /messages", "VALIDATION_FAILED");
  await row.getByRole("button", { name: "React" }).click();
  await row.getByRole("button", { name: "Heart" }).click();
  await expect(row).toContainText("Your reaction was not sent. Please try again.");
  await expect(row.locator(".reaction")).toHaveCount(0);
  await row.getByRole("button", { name: "React" }).click();
  await row.getByRole("button", { name: "Heart" }).click();
  await expect(row.locator(".reaction")).toContainText("❤️");
  await expect(row).not.toContainText("was not sent");
  finish();
});

test("a message of a kind that this version does not know leaves the rest usable", async ({ page }) => {
  const { api, received, launcher, sent, finish } = await start(page);
  api.lead.messages.push({
    id: "msg_hologram",
    sender: "business",
    created_at: "2026-12-29T10:30:00Z",
    type: "hologram",
  });
  api.say(api.lead, PROMPTS.buttons);
  await page.reload();
  await launcher.click();
  await expect(received.first()).toHaveText("This message cannot be displayed. Please refresh the chat.");
  await received.getByRole("button", { name: "Trial" }).click();
  await expect(sent.last()).toContainText("Trial");
  finish();
});
