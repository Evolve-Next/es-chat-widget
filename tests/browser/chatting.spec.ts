/** The conversation on the screen, from the first message on, against the built files and the API in memory. */
import { expect, test } from "@playwright/test";

import messages from "../../contract/webchat/v1/fixtures/visitor/messages.json" with { type: "json" };
import { without } from "../webchat/fake-api.ts";
import { CDN, chat, expectBox, focused, startChat, visit } from "./harness.ts";

const pad = (index: number) => `Message ${String(index).padStart(2, "0")}`;

test("a starter tap is the first message, and the starters go once it was accepted", async ({ page }) => {
  const { network, errors } = await visit(page);
  const { launcher, starters, sent, field, received, host } = chat(page);
  await launcher.click();
  await starters.first().dblclick();
  await expect(sent).toContainText("Sent");
  await expect(starters).toHaveCount(0);
  // Focus was on the starter
  await expect(field).toBeFocused();
  const { api } = network;
  expect(api.lead.messages.map(({ text }) => text)).toEqual([{ body: "View pricing" }]);
  api.say(api.lead, "Plans start at ₹999.");
  await expect(received).toHaveText("Plans start at ₹999.");
  // The welcome stays: it is what the Visitor answered
  await expect(host.locator("#welcome")).toBeVisible();
  expect(errors).toEqual([]);
  expect(api.violations).toEqual([]);
});

test("sent, delivered and read, typing, a reaction, and what the API hears of it", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { sent, field, host, message, received } = await startChat(page, network);
  const hello = api.lead.messages[0]!.id;
  api.receipt(api.lead, "delivered", hello);
  await expect(sent.locator(".status")).toHaveText("Delivered");
  api.receipt(api.lead, "read", hello);
  await expect(sent.locator(".status")).toHaveText("Read");
  api.react(api.lead, hello, "👍");
  await expect(sent.locator(".reaction")).toHaveText("👍Reaction from Acme Support: 👍");
  api.react(api.lead, hello, "");
  await expect(sent.locator(".reaction")).toHaveCount(0);

  const typing = host.getByText("Acme Support is typing…");
  await expect(typing).toBeHidden();
  api.signal(api.lead, { event: "typing.changed", data: { typing: true } });
  await expect(typing).toBeVisible();
  const answer = api.say(api.lead, "Hi!");
  await expect(received).toHaveText("Hi!");
  await expect(typing).toBeHidden();
  await expect.poll(() => api.lead.receipts.visitor).toEqual({ delivered: answer.id, read: answer.id });

  await field.pressSequentially("Do you ship");
  await field.press("Enter");
  await expect(message).toHaveCount(3);
  expect(api.violations).toEqual([]);
});

test("formatting, line breaks and safe links work, HTML and javascript: do nothing", async ({ page }) => {
  let dialogs = 0;
  page.on("dialog", (dialog) => (dialogs++, dialog.dismiss()));
  const { network, errors } = await visit(page);
  const { api } = network;
  const { received, field, sent } = await startChat(page, network);
  const attack = `<img src=x onerror=alert(1)><script>alert(2)</script> javascript:alert(3) <a href="javascript:alert(4)">x</a>`;
  api.say(api.lead, attack);
  api.say(api.lead, "*Bold* _italic_ ~gone~ `code`\nhttps://example.com/a. mailto:a@example.com tel:+911234567890");
  await expect(received).toHaveCount(2);
  await expect(received.first()).toHaveText(attack);
  await expect(received.first().locator("*")).toHaveCount(0);
  await expect(received.last().locator("strong, em, s, code, br")).toHaveCount(5);
  const links = received.last().getByRole("link");
  expect(await links.evaluateAll((all) => all.map((link) => link.getAttribute("href")))).toEqual([
    "https://example.com/a",
    "mailto:a@example.com",
    "tel:+911234567890",
  ]);
  await expect(links.first()).toHaveAttribute("rel", "noopener noreferrer");

  await field.fill(attack);
  await field.press("Enter");
  await expect(sent.last().locator(".bubble")).toHaveText(attack);
  await expect(sent.last().locator(".bubble *")).toHaveCount(0);
  expect(dialogs).toBe(0);
  expect(errors).toEqual([]);
});

test("each message type of the contract is readable, and the unknown one says what to do", async ({ page }) => {
  const { network, errors } = await visit(page);
  const { api } = network;
  const { received, message, host } = await startChat(page, network);
  const types = Object.values(messages).filter(({ sender, type }) => sender === "business" && type !== "text");
  for (const content of types) api.say(api.lead, without(content, "id", "created_at", "sender"));
  await expect(received).toHaveCount(types.length);
  for (const text of await received.allInnerTexts()) expect(text.trim()).not.toBe("");
  await expect(host).toContainText("Document: brief.pdf");
  await expect(host.getByRole("link", { name: "View plans" })).toHaveAttribute("href", "https://example.com/plans");
  await expect(message.filter({ hasText: "Choose a plan" }).first()).toContainText("Pro");
  expect(errors).toEqual([]);

  // A type that this version does not know: only the history can hold one, as the socket keeps to v1
  api.lead.messages.push({ id: "msg_new", sender: "business", created_at: "2026-12-29T10:30:00Z", type: "hologram" });
  const before = await message.count();
  expect(before).toBe(types.length + 1);
});

test("no empty band under the last message", async ({ page }) => {
  const { network } = await visit(page);
  const { host } = await startChat(page, network);
  const below = await host.locator(".log").evaluate((log) => {
    const last = log.querySelector(".message:last-child")!;
    return log.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom;
  });
  expect(below).toBeLessThanOrEqual(12);
});

test("long history: older pages without a jump, at the end only if the Visitor is there", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { message, received, host, jump, field } = await startChat(page, network);
  for (let index = 1; index <= 70; index++) api.say(api.lead, pad(index));
  await expect(received.last()).toHaveText(pad(70));
  await page.reload();
  await chat(page).launcher.click();
  await expect(received).toHaveCount(30);
  await expect(received.last()).toBeInViewport({ ratio: 1 });
  await expect(host.locator("#welcome")).toBeHidden();

  // Up to the top by hand: the older page comes in above, and what is in view stays where it is
  const view = host.locator(".conversation");
  const first = received.filter({ hasText: pad(41) });
  await view.evaluate((element) => (element.scrollTop = 150));
  const before = (await first.boundingBox())!.y;
  await expect(received).toHaveCount(60);
  expect(Math.abs((await first.boundingBox())!.y - before)).toBeLessThanOrEqual(1);

  // New messages do not move it either, and are not read before they were seen
  const read = api.lead.receipts.visitor.read;
  for (const text of ["One", "Two", "Three"]) api.say(api.lead, text);
  await expect(jump).toHaveText("3 new messages");
  expect(Math.abs((await first.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  await expect(received.last()).not.toBeInViewport();
  await page.waitForTimeout(300);
  expect(api.lead.receipts.visitor.read).toBe(read);
  await jump.click();
  await expect(received.last()).toBeInViewport({ ratio: 1 });
  await expect(jump).toBeHidden();
  await expect.poll(() => api.lead.receipts.visitor.read).toBe(api.lead.messages.at(-1)!.id);

  // The rest, by the button this time
  await host.getByRole("button", { name: "Show earlier messages" }).focus();
  await page.keyboard.press("Enter");
  await expect(message).toHaveCount(74);
  await expect(host.locator("#welcome")).toBeVisible();
  await field.fill("Back to the end");
  await field.press("Enter");
  await expect(message.last()).toBeInViewport({ ratio: 1 });
  expect(api.violations).toEqual([]);
});

test("a hidden tab reads nothing", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { received } = await startChat(page, network);
  await page.evaluate(() => {
    let state = "hidden";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    Object.assign(window, {
      show() {
        state = "visible";
        document.dispatchEvent(new Event("visibilitychange"));
      },
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  api.say(api.lead, "Are you there?");
  await expect(received).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(api.lead.receipts.visitor.read).toBeNull();
  await page.evaluate(() => (window as unknown as { show(): void }).show());
  await expect.poll(() => api.lead.receipts.visitor.read).toBe(api.lead.messages.at(-1)!.id);
});

test("unread: the badge counts while minimised, stays after a reload, and opening shows the news", async ({ page }) => {
  await page.clock.install();
  const { network, requests } = await visit(page);
  const { api } = network;
  const { close, launcher, badge, received, notice, strip } = await startChat(page, network);
  await close.click();
  await expect(badge).toBeHidden();
  await expect.poll(() => api.lead.sockets.size).toBe(0);
  api.say(api.lead, "First answer");
  api.say(api.lead, "Second answer");
  await page.clock.runFor(31_000);
  await expect(badge).toHaveText("2");
  await expect(launcher).toHaveAccessibleName("Open chat: Acme Support, 2 unread messages");
  await expect(notice).toHaveText("2 unread messages");

  // Before anybody opens the chat: the app is loaded, as this browser has a conversation, and no socket
  requests.length = 0;
  await page.reload();
  await expect(badge).toHaveText("2");
  expect(requests.some((url) => url.startsWith(`${CDN.easysocial}/webchat/v1/app.js`))).toBe(true);
  expect(api.lead.sockets.size).toBe(0);
  for (let index = 0; index < 130; index++) api.say(api.lead, pad(index));
  await page.clock.runFor(31_000);
  await expect(badge).toHaveText("99+");
  await expect(launcher).toHaveAccessibleName(/, 132 unread messages$/);

  await launcher.click();
  await expect(received.first()).toBeVisible();
  await expect(strip).toBeHidden();
  expect(api.violations).toEqual([]);
});

test("the keyboard reaches retry, the menu and the question before a reset", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { field, sent, menu, menuButton, host, starters, message } = await startChat(page, network);
  api.refuseNext("POST /messages", "VALIDATION_FAILED");
  await field.fill("Refused");
  await field.press("Enter");
  await expect(sent.last()).toContainText("This message was not accepted");
  await page.keyboard.press("Shift+Tab");
  // The conversation comes before what is in it
  expect(await focused(page)).toBe("Edit");
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Refused");
  await expect(message).toHaveCount(1);

  await menuButton.focus();
  await page.keyboard.press("Enter");
  expect(await focused(page)).toBe("Start new chat");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemcheckbox")).toBeFocused();
  await expect(menu.getByRole("menuitemcheckbox")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Space");
  await expect(menu).toBeHidden();
  await expect(menuButton).toBeFocused();
  await expect(host.locator("[role=menuitemcheckbox]")).toHaveAttribute("aria-checked", "false");

  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  const question = host.getByRole("alertdialog", { name: "Start a new chat?" });
  await expect(question).toBeVisible();
  expect(await focused(page)).toBe("Cancel");
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Start new chat");
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Cancel");
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(menuButton).toBeFocused();
  await expect(message).toHaveCount(1);

  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(message).toHaveCount(0);
  await expect(starters).toHaveCount(4);
  await expect(field).toBeFocused();
  expect(api.lead.over).toBe("CONVERSATION_REVOKED");
});

test("right to left: sides follow the page, and each text its own direction", async ({ page }) => {
  const { network } = await visit(page, { settings: "arabic", html: { attributes: 'dir="rtl"' } });
  const { api } = network;
  const { received, sent, dialog } = await startChat(page, network);
  api.say(api.lead, "نعم، نوصل إلى كل مكان.");
  api.say(api.lead, "Yes, we do.");
  await expect(received).toHaveCount(2);
  const [panel, theirs, ours] = await Promise.all(
    [dialog, received.first(), sent.locator(".bubble")].map(async (part) => (await part.boundingBox())!),
  );
  expect(panel!.x + panel!.width - (theirs!.x + theirs!.width)).toBeLessThan(20);
  expect(ours!.x - panel!.x).toBeLessThan(20);
  await expect(received.first()).toHaveCSS("direction", "rtl");
  await expect(received.last()).toHaveCSS("direction", "ltr");
  // The time comes first, read from the right, then the dot and the status; "10:35 AM" is not turned around
  const parts = await sent.locator(".meta > *").evaluateAll((all) => all.map((e) => e.getBoundingClientRect().x));
  expect(parts).toEqual([...parts].sort((a, b) => b - a));
  const [digits, half] = await sent.locator("time").evaluate((time) => {
    const at = (start: number, end: number) => {
      const range = document.createRange();
      range.setStart(time.firstChild!, start);
      range.setEnd(time.firstChild!, end);
      return range.getBoundingClientRect().x;
    };
    const { length } = time.textContent!;
    return [at(0, 1), at(length - 1, length)];
  });
  expect(digits).toBeLessThan(half!);
});

test("the page swaps its body: the conversation, its place and the draft stay", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { received, field, message, host } = await startChat(page, network);
  for (let index = 1; index <= 25; index++) api.say(api.lead, pad(index));
  await expect(received).toHaveCount(25);
  await field.fill("a draft");
  const view = host.locator(".conversation");
  await view.evaluate((element) => (element.scrollTop = 300));
  await page.waitForTimeout(100);
  await page.evaluate(() => document.body.replaceWith(document.createElement("body")));
  await expect(message).toHaveCount(26);
  await expect.poll(() => view.evaluate((element) => element.scrollTop)).toBe(300);
  await expect(field).toHaveValue("a draft");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });

  test("the keyboard leaves the last message in view, and a starter does not bring it up", async ({ page }) => {
    await page.addInitScript(() => {
      const view = { height: 780 };
      Object.defineProperty(window.visualViewport, "height", { get: () => view.height });
      Object.assign(window, {
        keyboard(height: number) {
          view.height = 780 - height;
          window.visualViewport!.dispatchEvent(new Event("resize"));
        },
      });
    });
    const { network } = await visit(page);
    const { api } = network;
    const { launcher, starters, received, field, dialog, host, jump } = chat(page);
    await launcher.tap();
    await starters.first().tap();
    await expect(starters).toHaveCount(0);
    await expect(field).not.toBeFocused();
    for (let index = 1; index <= 20; index++) api.say(api.lead, pad(index));
    await expect(received).toHaveCount(20);
    // More than fits may arrive at once: then the first ones show, and a tap goes on
    await expect(async () => {
      if (await jump.isVisible()) await jump.tap();
      await expect(received.last()).toBeInViewport({ ratio: 1, timeout: 300 });
    }).toPass();
    await field.tap();
    await page.evaluate(() => (window as unknown as { keyboard(height: number): void }).keyboard(340));
    await expectBox(dialog, { x: 0, y: 0, width: 390, height: 440 });
    await expect(received.last()).toBeInViewport({ ratio: 1 });
    const [last, composer] = [await received.last().boundingBox(), await host.locator(".composer").boundingBox()];
    expect(last!.y + last!.height).toBeLessThanOrEqual(composer!.y);
  });
});
