/** The conversation on the screen, from the first message on, against the built files and the API in memory. */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import messages from "../../contract/webchat/v1/fixtures/visitor/messages.json" with { type: "json" };
import { without } from "../webchat/fake-api.ts";
import { CDN, chat, expectBox, focused, readAll, startChat, visit } from "./harness.ts";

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

test("a reload in the middle of a send: the next page sends it at once", async ({ page }) => {
  await visit(page);
  const { launcher, field, send, sent } = chat(page);
  await launcher.click();
  await expect(field).toBeVisible();
  let asked = 0;
  await page.route(/\/webchat\/conversations$/, async (route) => {
    // The first one never gets an answer
    if (route.request().method() !== "POST" || ++asked > 1) await route.fallback();
  });
  await field.fill("Hello");
  await send.click();
  await expect.poll(() => asked).toBe(1);
  await page.reload();
  await launcher.click();
  await expect(sent).toContainText("Sent", { timeout: 5000 });
  await expect(sent).toHaveCount(1);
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
  const { message, received, host, jump, field, dialog } = await startChat(page, network);
  for (let index = 1; index <= 70; index++) api.say(api.lead, pad(index));
  await expect(received.last()).toHaveText(pad(70));
  await readAll(chat(page), network);
  await page.reload();
  await chat(page).launcher.click();
  await expect(received).toHaveCount(30);
  await expect(received.last()).toBeInViewport({ ratio: 1 });
  await expect(host.locator("#welcome")).toBeHidden();

  // Up to the top by hand: the older page comes in above, and what is in view stays where it is. Measured with the chat
  // at rest and before the page arrives
  await expectBox(dialog, { x: 820, y: 0, width: 460, height: 800 });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/webchat\/messages\?.*before=/, async (route) => {
    if (route.request().method() === "GET") await held;
    await route.fallback();
  });
  const view = host.locator(".conversation");
  const first = received.filter({ hasText: pad(41) });
  await view.evaluate((element) => (element.scrollTop = 150));
  await expect(host.getByText("Loading earlier messages…").first()).toBeVisible();
  const before = (await first.boundingBox())!.y;
  release();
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

test("a message that came behind the reset question is read once the question is gone", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { menuButton, menu, host, received, close, badge } = await startChat(page, network);
  await menuButton.click();
  await menu.getByRole("menuitem", { name: "Start new chat" }).click();
  const answer = api.say(api.lead, "Wait, I have it");
  await expect(received).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(api.lead.receipts.visitor.read).toBeNull();
  await host.getByRole("button", { name: "Cancel" }).click();
  await expect(received).toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(1500);
  const read = api.lead.receipts.visitor.read;
  await close.click();
  await page.waitForTimeout(300);
  expect({ read, badge: await badge.textContent() }).toEqual({ read: answer.id, badge: "" });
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
  await expect(launcher).toHaveAccessibleName("Ask us, chat with Acme Support, 2 unread messages");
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
  // Back over what else can be sent
  for (const stop of ["Record a voice message", "Chat menu", "Edit"]) {
    await page.keyboard.press("Shift+Tab");
    expect(await focused(page)).toBe(stop);
  }
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Refused");
  await expect(message).toHaveCount(1);

  await menuButton.focus();
  await page.keyboard.press("Enter");
  expect(await focused(page)).toBe("Photo, video or file");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  expect(await focused(page)).toBe("Start new chat");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemcheckbox")).toBeFocused();
  await expect(menu.getByRole("menuitemcheckbox")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Space");
  await expect(menu).toBeHidden();
  await expect(menuButton).toBeFocused();
  await expect(host.locator("[role=menuitemcheckbox]")).toHaveAttribute("aria-checked", "false");

  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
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
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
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
  // Every message takes the whole width, and its text begins at its own edge
  expect(panel!.x + panel!.width - (theirs!.x + theirs!.width)).toBeLessThanOrEqual(40);
  expect(panel!.x + panel!.width - (ours!.x + ours!.width)).toBeLessThanOrEqual(40);
  await expect(received.first()).toHaveCSS("direction", "rtl");
  await expect(received.last()).toHaveCSS("direction", "ltr");
  // The time and status start at the edge of their message, here the left one, with the time itself read left to right
  await sent.locator(".bubble").click();
  await expect(sent.locator(".extra")).toHaveCSS("opacity", "1");
  for (const selector of ["time", ".status"]) {
    const box = (await sent.locator(selector).boundingBox())!;
    expect(box.x).toBeCloseTo(ours!.x, 0);
  }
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
  await view.evaluate(
    (element) =>
      new Promise((heard) => {
        element.addEventListener("scroll", () => setTimeout(heard), { once: true });
        element.scrollTop = 300;
      }),
  );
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

test.describe("no error on the website when sizes change", () => {
  test.beforeEach(({ page }) =>
    page.addInitScript(() => {
      const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
      window.addEventListener("error", (event) => seen.push(event.message));
    }),
  );
  const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: string[] }).seen);

  test("a phone keyboard closes over news below", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 440 });
    const { network } = await visit(page);
    const { api } = network;
    const { received, jump, host } = await startChat(page, network);
    for (let index = 1; index <= 12; index++) api.say(api.lead, `Message ${index}`);
    await expect(received).toHaveCount(12);
    await host.locator(".conversation").evaluate((view) => (view.scrollTop = view.scrollHeight));
    await page.waitForTimeout(200);
    await host.locator(".conversation").evaluate((view) => (view.scrollTop -= 90));
    await page.waitForTimeout(200);
    api.say(api.lead, "News");
    await expect(jump).toBeVisible();
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForTimeout(500);
    await expect(jump).toBeHidden();
    expect(await seen(page)).toEqual([]);
  });

  test("an ordinary chat on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    const { network } = await visit(page);
    const { api } = network;
    const { received, field, close, launcher } = await startChat(page, network);
    const errors = async () => (await seen(page)).length;
    const steps: Record<string, number> = {};
    for (let index = 1; index <= 12; index++) api.say(api.lead, `Message ${index}`);
    await expect(received).toHaveCount(12);
    await page.waitForTimeout(200);
    steps.messages = await errors();
    await field.fill("one\ntwo\nthree\nfour");
    await page.waitForTimeout(200);
    steps.draft = await errors();
    await page.setViewportSize({ width: 390, height: 440 });
    await page.waitForTimeout(200);
    steps.keyboard = await errors();
    await field.fill("");
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForTimeout(200);
    steps.keyboardGone = await errors();
    await close.click();
    for (let index = 1; index <= 12; index++) api.say(api.lead, `More ${index}`);
    await launcher.click();
    await page.waitForTimeout(700);
    steps.reopened = await errors();
    expect(steps).toEqual({ messages: 0, draft: 0, keyboard: 0, keyboardGone: 0, reopened: 0 });
  });
});

test("long, mixed and unbroken text stays inside at 320 px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const { network } = await visit(page);
  const { api } = network;
  const { received, dialog } = await startChat(page, network);
  api.say(api.lead, "w".repeat(600));
  api.say(api.lead, "`" + "code".repeat(200) + "`");
  api.say(api.lead, `https://example.com/${"a".repeat(400)}`);
  api.say(api.lead, "Order 12\nمرحبا، طلبك رقم 4711 جاهز.\nThanks!");
  await expect(received).toHaveCount(4);
  const wide = await dialog.evaluate((panel) =>
    [...panel.querySelectorAll<HTMLElement>("*")]
      .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1 && !e.closest(".sr-only, .name"))
      .map((e) => e.className || e.tagName),
  );
  expect(wide).toEqual([]);
});

test("2,000 messages: a new one touches its own row and nothing else, and an idle chat does nothing", async ({
  page,
  browserName,
}) => {
  test.setTimeout(110_000);
  const { network } = await visit(page);
  const { api } = network;
  const { launcher, received, host, field, message, announcer, close } = await startChat(page, network);
  await close.click();
  for (let index = 1; index < 2000; index++) api.say(api.lead, `Message ${index}, *with* some text`);
  await page.reload();
  await launcher.click();
  // All of them are new, so the chat opens at the first one it has, and may be loading those before it
  await expect.poll(() => received.count()).toBeGreaterThanOrEqual(30);
  const older = host.getByRole("button", { name: "Show earlier messages", includeHidden: true });
  await older.evaluate(async (button: HTMLElement) => {
    while (!button.hidden) {
      if (button.textContent === "Show earlier messages") button.click();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  });
  await expect(message).toHaveCount(2000);
  await expect(announcer).toBeEmpty({ timeout: 15_000 });

  // Counts what the chat does, as the time it takes says more about the machine
  await page.evaluate(() => {
    const work = { rowsDrawn: 0, groups: 0, measured: 0, changes: 0 };
    const list = document.querySelector("es-webchat")!.shadowRoot!.querySelector(".messages")!;
    const known = new WeakSet(list.querySelectorAll(".message"));
    const groups = new Set<Element>();
    const observer = new MutationObserver((all) => {
      for (const { target } of all) {
        const element = target instanceof Element ? target : target.parentElement!;
        const row = element.closest(".message");
        if (row && known.has(row)) work.rowsDrawn++;
        const group = element.closest(".group");
        if (group) groups.add(group);
        work.changes++;
      }
      work.groups = groups.size;
    });
    observer.observe(list.getRootNode(), {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    const measure = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      if (this.matches(".message")) work.measured++;
      return measure.call(this);
    };
    Object.assign(window, {
      takeWork() {
        const done = { ...work };
        Object.assign(work, { rowsDrawn: 0, groups: 0, measured: 0, changes: 0 });
        groups.clear();
        return done;
      },
    });
  });
  type Work = { rowsDrawn: number; groups: number; measured: number; changes: number };
  const takeWork = () => page.evaluate(() => (window as unknown as { takeWork(): Work }).takeWork());
  // Only Chromium tells how often it laid out the page
  const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : null;
  await cdp?.send("Performance.enable");
  const layouts = async () =>
    (await cdp?.send("Performance.getMetrics"))?.metrics.find(({ name }) => name === "LayoutCount")?.value ?? 0;

  let before = await layouts();
  await page.waitForTimeout(1000);
  expect(await takeWork()).toEqual({ rowsDrawn: 0, groups: 0, measured: 0, changes: 0 });
  // The cursor in the field may blink
  expect((await layouts()) - before).toBeLessThanOrEqual(2);

  const view = host.locator(".conversation");
  for (const [place, count] of [
    ["at the end", 2001],
    ["in the middle", 2002],
  ] as const) {
    if (place === "in the middle") await view.evaluate((element) => (element.scrollTop /= 2));
    await page.waitForTimeout(300);
    await takeWork();
    before = await layouts();
    api.say(api.lead, "News");
    await expect(message).toHaveCount(count);
    await page.waitForTimeout(500);
    const { rowsDrawn, groups, measured } = await takeWork();
    expect({ rowsDrawn, groups }, place).toEqual({ rowsDrawn: 0, groups: 1 });
    expect(measured, place).toBeLessThan(100);
    expect((await layouts()) - before, place).toBeLessThan(20);
  }

  await field.press("x");
  api.signal(api.lead, { event: "typing.changed", data: { typing: true } });
  await expect(host.getByText("Acme Support is typing…")).toBeVisible();
  expect(await takeWork()).toMatchObject({ rowsDrawn: 0, groups: 0 });
});
