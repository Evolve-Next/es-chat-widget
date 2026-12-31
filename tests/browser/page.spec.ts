/** Page design behaviours: column geometry, headings, spacer, quiet past, and inline choices. */
import { expect, test } from "@playwright/test";

import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import { chat, expectBox, newNetwork, readAll, startChat, visit } from "./harness.ts";
import { PROMPTS } from "./samples.ts";

test("column of 460 px over the full height on both sides", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await visit(page);
  await chat(page).launcher.click();
  await expectBox(chat(page).dialog, { x: 820, y: 0, width: 460, height: 800 });

  const leftSettings = {
    ...wireFixtures.default,
    appearance: { ...wireFixtures.default.appearance, position: "left" as const },
  };
  await visit(page, { settings: leftSettings });
  await chat(page).launcher.click();
  await expectBox(chat(page).dialog, { x: 0, y: 0, width: 460, height: 800 });
});

test.describe("full screen on a phone and keyboard with spacer", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("fills the phone screen and keeps the heading and answer in view when the keyboard opens", async ({ page }) => {
    await page.addInitScript(() => {
      const view = { height: 844 };
      Object.defineProperty(window.visualViewport, "height", { get: () => view.height });
      Object.assign(window, {
        keyboard(height: number) {
          view.height = 844 - height;
          window.visualViewport!.dispatchEvent(new Event("resize"));
        },
      });
    });
    const { network } = await visit(page);
    const { api } = network;
    const { launcher, dialog, field, sent, received, host } = chat(page);
    await launcher.tap();
    await expectBox(dialog, { x: 0, y: 0, width: 390, height: 844 });

    await field.fill("Delivery times?");
    await chat(page).send.tap();
    await expect(sent).toContainText("Sent");
    api.say(api.lead, "Orders arrive within 2 business days.");
    await expect(received).toHaveText("Orders arrive within 2 business days.");

    await field.fill("Line 1\nLine 2\nLine 3");
    await page.evaluate(() => (window as unknown as { keyboard(height: number): void }).keyboard(360));
    await expectBox(dialog, { x: 0, y: 0, width: 390, height: 484 });
    const [headingBox, answerBox, composerBox] = await Promise.all([
      sent.boundingBox(),
      received.boundingBox(),
      host.locator(".composer").boundingBox(),
    ]);
    expect(headingBox!.y).toBeGreaterThanOrEqual(0);
    expect(answerBox!.y + answerBox!.height).toBeLessThanOrEqual(composerBox!.y + 1);
  });
});

test("heading stands at the top after sending while short and long answers grow below, and past turns dim", async ({
  page,
}) => {
  const { network } = await visit(page);
  const { api } = network;
  const { field, sent, received, host, jump } = await startChat(page, network);
  const view = host.locator(".conversation");
  const room = host.locator(".room");

  // Heading stands near the top of the view, with the spacer holding the space below
  const viewTop = (await view.boundingBox())!.y;
  const headY = (await sent.first().boundingBox())!.y;
  expect(headY - viewTop).toBeGreaterThanOrEqual(10);
  expect(headY - viewTop).toBeLessThanOrEqual(30);
  expect(await room.evaluate((el) => parseFloat(getComputedStyle(el).height))).toBeGreaterThan(200);

  // Short answer grows below without moving the heading, and counts as seen
  const short = api.say(api.lead, "Yes, same-day delivery is available before 4 pm.");
  await expect(received.first()).toHaveText("Yes, same-day delivery is available before 4 pm.");
  expect(Math.abs((await sent.first().boundingBox())!.y - headY)).toBeLessThanOrEqual(2);
  await expect.poll(() => api.lead.receipts.visitor.read).toBe(short.id);
  await expect(jump).toBeHidden();

  // Growing the message field keeps the heading and short answer in view
  const heightBefore = (await field.boundingBox())!.height;
  await field.fill("First line\nSecond line\nThird line\nFourth line");
  expect((await field.boundingBox())!.height).toBeGreaterThan(heightBefore);
  expect(Math.abs((await sent.first().boundingBox())!.y - headY)).toBeLessThanOrEqual(2);
  await expect(received.first()).toBeInViewport({ ratio: 1 });

  // Second turn: earlier turn gets the quiet colour, new heading stands at top, long answer grows below
  await field.fill("Tell me the full warranty terms");
  await field.press("Enter");
  await expect(sent).toHaveCount(2);
  await expect(sent.first()).toHaveClass(/past/);
  await expect(host.locator(".message.business").first()).toHaveClass(/past/);
  await expect(sent.last()).not.toHaveClass(/past/);
  // Wait for the 340 ms flight (rule 13) to land before measuring the resting heading position
  await expect(sent.last().locator(".bubble")).toHaveCSS("opacity", "1");
  const secondHeadY = (await sent.last().boundingBox())!.y;
  expect(secondHeadY - viewTop).toBeGreaterThanOrEqual(10);
  expect(secondHeadY - viewTop).toBeLessThanOrEqual(30);

  const longAnswer = Array.from({ length: 30 }, (_, i) => `Clause ${i + 1}: Every lamp is covered for two years.`).join(
    "\n",
  );
  const longMessage = api.say(api.lead, longAnswer);
  await expect(received).toHaveCount(2);
  expect(Math.abs((await sent.last().boundingBox())!.y - secondHeadY)).toBeLessThanOrEqual(2);
  expect(await room.evaluate((el) => parseFloat(getComputedStyle(el).height))).toBe(0);
  // Bottom of the long answer is below the fold, so "1 new message" shows until scrolled
  await expect(jump).toHaveText("1 new message");
  expect(api.lead.receipts.visitor.read).toBe(short.id);
  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(() => api.lead.receipts.visitor.read).toBe(longMessage.id);
});

test("one tap goes to the end of a long answer whose beginning is on the screen, also below a long question", async ({
  page,
}) => {
  const { network } = await visit(page);
  const { api } = network;
  const { field, sent, received, jump } = await startChat(page, network);
  await field.fill("Tell me the full warranty terms of the lamp, of its shade and of the bulbs that come with it");
  await field.press("Enter");
  await expect(sent.last()).toContainText("Sent");
  const answer = api.say(
    api.lead,
    Array.from({ length: 40 }, (_, i) => `Clause ${i + 1}: Every lamp is covered for two years.`).join("\n"),
  );
  await expect(received).toHaveCount(1);
  await expect(jump).toHaveText("1 new message");
  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(() => api.lead.receipts.visitor.read).toBe(answer.id);
});

test("scrolled-up Visitor is not moved by arriving messages, and seen/'new messages' work with the spacer", async ({
  page,
}) => {
  const { network } = await visit(page);
  const { api } = network;
  const { field, sent, received, host, jump } = await startChat(page, network);
  for (let i = 1; i <= 15; i++) api.say(api.lead, `Earlier reply ${i}`);
  await expect(received).toHaveCount(15);
  await readAll(chat(page), network);

  // Send a new question so the spacer is active
  await field.fill("New question");
  await field.press("Enter");
  await expect(sent).toHaveCount(2);
  expect(await host.locator(".room").evaluate((el) => parseFloat(getComputedStyle(el).height))).toBeGreaterThan(200);

  // Scroll up to read earlier messages while the spacer is there
  const view = host.locator(".conversation");
  await view.evaluate((el) => (el.scrollTop = 120));
  await page.waitForTimeout(100);
  const anchor = received.filter({ hasText: "Earlier reply 3" });
  const beforeY = (await anchor.boundingBox())!.y;
  const beforeRead = api.lead.receipts.visitor.read;

  const arriving = api.say(api.lead, "Here is the answer to your new question.");
  await expect(received).toHaveCount(16);
  await page.waitForTimeout(200);
  expect(Math.abs((await anchor.boundingBox())!.y - beforeY)).toBeLessThanOrEqual(1);
  expect(api.lead.receipts.visitor.read).toBe(beforeRead);
  await expect(jump).toHaveText("1 new message");

  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(() => api.lead.receipts.visitor.read).toBe(arriving.id);
});

test("older messages load without a jump while the spacer is there", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { field, received, host, launcher } = await startChat(page, network);
  for (let i = 1; i <= 50; i++) api.say(api.lead, `History ${String(i).padStart(2, "0")}`);
  await expect(received).toHaveCount(50);
  await readAll(chat(page), network);
  await page.reload();
  await launcher.click();
  await expect(received).toHaveCount(30);

  // Send a new message so the spacer is active while hasOlder is still true
  await field.fill("Latest turn");
  await field.press("Enter");
  await expect(host.locator(".room")).toBeVisible();
  expect(await host.locator(".room").evaluate((el) => parseFloat(getComputedStyle(el).height))).toBeGreaterThan(200);

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/webchat\/messages\?.*before=/, async (route) => {
    if (route.request().method() === "GET") await held;
    await route.fallback();
  });

  const view = host.locator(".conversation");
  const firstLoaded = received.filter({ hasText: "History 21" });
  await view.evaluate((el) => (el.scrollTop = 120));
  await expect(host.getByText("Loading earlier messages…").first()).toBeVisible();
  const beforeY = (await firstLoaded.boundingBox())!.y;
  release();
  await expect(received).toHaveCount(50);
  expect(Math.abs((await firstLoaded.boundingBox())!.y - beforeY)).toBeLessThanOrEqual(1);
});

test("news in the instant after a scroll, before the browser tells of it, do not take the Visitor back", async ({
  page,
}) => {
  const { network } = await visit(page);
  const { api } = network;
  const { received, host, jump } = await startChat(page, network);
  for (let i = 1; i <= 25; i++) api.say(api.lead, `History ${i}`);
  await expect(received).toHaveCount(25);
  await readAll(chat(page), network);
  await expect(jump).toBeHidden();
  const view = host.locator(".conversation");
  const place = await view.evaluate((element) => {
    // The event of the browser never comes, which is the longest possible wait for it
    element.parentNode!.addEventListener("scroll", (event) => event.stopImmediatePropagation(), true);
    return (element.scrollTop -= 300);
  });
  api.say(api.lead, "News");
  await expect(received).toHaveCount(26);
  await expect(jump).toBeVisible();
  expect(await view.evaluate((element) => element.scrollTop)).toBeCloseTo(place, 0);
});

test("90-character heading threshold counts Unicode characters including emoji (90 vs 91)", async ({ page }) => {
  const { network } = await visit(page);
  const { field, sent } = await startChat(page, network);
  await field.fill("🙂".repeat(90));
  await field.press("Enter");
  await expect(sent).toHaveCount(2);
  await expect(sent.nth(1)).not.toHaveClass(/long/);
  await expect(sent.nth(1).locator(".bubble")).toHaveCSS("font-size", "24px");
  await expect(sent.nth(1).locator(".bubble")).toHaveCSS("line-height", "31px");

  await field.fill("🙂".repeat(91));
  await field.press("Enter");
  await expect(sent).toHaveCount(3);
  await expect(sent.nth(2)).toHaveClass(/long/);
  await expect(sent.nth(2).locator(".bubble")).toHaveCSS("font-size", "18px");
  await expect(sent.nth(2).locator(".bubble")).toHaveCSS("line-height", "27px");
});

test("inline choices: double tap sends once, failed choice returns with notice, and later message leaves open question usable", async ({
  page,
}) => {
  const { network } = await visit(page);
  const { api } = network;
  const { received, sent, host } = await startChat(page, network);
  const answers = () => api.lead.messages.filter(({ sender, type }) => sender === "visitor" && type === "interactive");

  // Later message below an open question keeps choices open
  api.say(api.lead, PROMPTS.buttons);
  api.say(api.lead, "Take your time, we are right here.");
  await expect(received).toHaveCount(2);
  await expect(received.first().locator(".choice")).toHaveCount(3);

  // Failed choice brings choices back with its notice
  api.refuseNext("POST /messages", "VALIDATION_FAILED");
  await received.first().getByRole("button", { name: "Basic" }).click();
  await expect(received.first().locator(".choice-notice")).toHaveText("Your choice was not sent. Please choose again.");
  await expect(received.first().locator(".choice:visible")).toHaveCount(3);

  // Double tap on a choice sends exactly one answer
  await received.first().getByRole("button", { name: "Pro" }).dblclick();
  await expect(sent.last()).toContainText("Pro");
  await expect(sent.last()).toContainText("Sent");
  await expect(received.first().locator(".choice:visible")).toHaveCount(0);
  expect(answers()).toHaveLength(1);
  // Answered question shows its answer once, also after reload
  await expect(host.locator(".message").filter({ hasText: "Pro" })).toHaveCount(1);
  await page.reload();
  await chat(page).launcher.click();
  await expect(received.first().locator(".choice:visible")).toHaveCount(0);
  await expect(host.locator(".message").filter({ hasText: "Pro" })).toHaveCount(1);
});

test("calendar shows only weeks with offered days across two months with its time zone line", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { received } = await startChat(page, network);
  api.say(api.lead, PROMPTS.date);
  const cal = received.locator(".calendar");
  await expect(cal.locator(".month")).toHaveText(["January 2027", "February 2027"]);
  // Jan 2027 has offered days 7, 8 (week 1) and 15 (week 2) -> 2 rows; Feb 2027 has 1 (week 0) -> 1 row
  await expect(cal.locator("table").nth(0).locator("tbody tr")).toHaveCount(2);
  await expect(cal.locator("table").nth(1).locator("tbody tr")).toHaveCount(1);
  await expect(cal.locator(".zone")).toHaveText("Dates in the time zone Asia/Kolkata");
});

test("answer from another tab hides the choices and shows the answer once", async ({ context }) => {
  const network = newNetwork();
  const { api } = network;
  const [one, two] = [await context.newPage(), await context.newPage()];
  await visit(one, { network });
  const first = await startChat(one, network);
  await visit(two, { network });
  const second = chat(two);
  await second.launcher.click();

  api.say(api.lead, PROMPTS.csat);
  await expect(second.received.locator(".choice")).toHaveCount(5);
  await first.received.getByRole("button", { name: "Good" }).click();
  await expect(second.received.locator(".choice:visible")).toHaveCount(0);
  await expect(second.host.locator(".message").filter({ hasText: "Good" })).toHaveCount(1);
});

test("send button stays in solid colour while empty, focuses field without sending, buttons have no card, and '+' menu items use ink without icon indent", async ({
  page,
}) => {
  const { network } = await visit(page);
  const { api } = network;
  const { launcher, field, send, close, menuButton, received, sent, host } = chat(page);
  await launcher.click();
  await close.focus();
  await expect(send).toBeEnabled();
  await send.click();
  await expect(field).toBeFocused();
  await expect(sent).toHaveCount(0);
  expect(api.leads).toHaveLength(0);

  await field.fill("Hi");
  await send.click();
  await expect(sent).toContainText("Sent");
  api.say(api.lead, PROMPTS.buttons);
  await expect(received.locator(".choice")).toHaveCount(3);

  const groupStyle = await received.locator(".choices").evaluate((el) => {
    const s = getComputedStyle(el);
    return { borderTopWidth: s.borderTopWidth, backgroundColor: s.backgroundColor };
  });
  expect(groupStyle.borderTopWidth).toBe("0px");
  expect(groupStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");

  await menuButton.click();
  const menuLook = await host.locator(".panel").evaluate((panel) => {
    const ink = getComputedStyle(panel).color;
    const items = [...panel.querySelectorAll<HTMLElement>("#menu .menu-item")];
    return {
      ink,
      colors: items.map((item) => getComputedStyle(item).color),
      icons: items.filter((item) => item.querySelector("svg")).length,
      paddings: items.map((item) => getComputedStyle(item).paddingLeft),
    };
  });
  expect(menuLook.icons).toBe(0);
  expect(new Set(menuLook.colors)).toEqual(new Set([menuLook.ink]));
  expect(new Set(menuLook.paddings)).toEqual(new Set(["14px"]));
});

test("polish details: closed screen, notice gap, WhatsApp button, upload bar, text buttons, business spacing, Turnstile wording", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const network = newNetwork();
  network.api.business.isAvailable = false;
  await visit(page, { network });
  const { launcher, starters, unavailable, host } = chat(page);
  await launcher.click();
  await expect(unavailable).toBeVisible();
  // 1. Closed on first screen: no starters, closed block edges match conversation text
  await expect(starters).toHaveCount(0);
  const edges = await host.locator(".panel").evaluate((panel) => {
    const w = panel.querySelector("#welcome")!.getBoundingClientRect();
    const u = panel.querySelector(".unavailable p")!.getBoundingClientRect();
    const b = panel.querySelector(".unavailable .whatsapp-button")!.getBoundingClientRect();
    return { wLeft: w.left, wRight: w.right, uLeft: u.left, uRight: u.right, bLeft: b.left, bRight: b.right };
  });
  expect(Math.abs(edges.uLeft - edges.wLeft)).toBeLessThanOrEqual(1);
  expect(Math.abs(edges.uRight - edges.wRight)).toBeLessThanOrEqual(1);
  expect(Math.abs(edges.bLeft - edges.wLeft)).toBeLessThanOrEqual(1);
  expect(Math.abs(edges.bRight - edges.wRight)).toBeLessThanOrEqual(1);
  // 3. WhatsApp button: not underlined, flex-centered
  const wa = unavailable.locator(".whatsapp-button");
  await expect(wa).toHaveCSS("text-decoration-line", "none");
  await expect(wa).toHaveCSS("display", "flex");
  await expect(wa).toHaveCSS("align-items", "center");
  await expect(wa).toHaveCSS("justify-content", "center");

  // 2. Notice below welcome (outdated) has clear spacing
  const outdatedNet = newNetwork();
  outdatedNet.api.refuseNext("GET /availability", "WIDGET_UPDATE_REQUIRED");
  await visit(page, { network: outdatedNet });
  await chat(page).launcher.click();
  await expect(chat(page).host.locator(".outdated")).toBeVisible();
  const welcomeGap = await chat(page)
    .host.locator(".panel")
    .evaluate((panel) => {
      const w = panel.querySelector("#welcome")!.getBoundingClientRect();
      const n = panel.querySelector(".outdated")!.getBoundingClientRect();
      return n.top - w.bottom;
    });
  expect(welcomeGap).toBeGreaterThanOrEqual(20);

  // 7. Turnstile wording
  const verifyNet = newNetwork();
  verifyNet.api.business.needsVerification = true;
  await visit(page, { network: verifyNet });
  await chat(page).launcher.click();
  await chat(page).field.fill("Hello");
  await chat(page).field.press("Enter");
  await expect(chat(page).host.locator(".check")).toHaveText(/Checked by Cloudflare Turnstile\s*Privacy terms/);

  // 4, 5, 6, 19, 20. Business spacing (~14 px), limit notice edge/gap, borderless files, tray alignment, 3 px bar
  await page.evaluate(() => localStorage.clear());
  const chatNet = newNetwork();
  await visit(page, { network: chatNet });
  const parts = await startChat(page, chatNet);

  chatNet.api.say(chatNet.api.lead, "First business line.");
  chatNet.api.say(chatNet.api.lead, "Second business line.");
  await expect(parts.received).toHaveCount(2);
  const gap = await parts.host.locator(".panel").evaluate((panel) => {
    const [a, b] = panel.querySelectorAll(".message.business .bubble");
    return b!.getBoundingClientRect().top - a!.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(12);
  expect(gap).toBeLessThanOrEqual(16);

  chatNet.api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
  await parts.field.fill("One too many");
  await parts.field.press("Enter");
  await expect(parts.host.locator(".hint").first()).toBeVisible();
  const hintAlign = await parts.host.locator(".panel").evaluate((panel) => {
    const convLeft = panel.querySelector(".message.visitor .bubble")!.getBoundingClientRect().left;
    const hint = panel.querySelector(".hint")!;
    const box = panel.querySelector(".composer-box")!;
    const range = document.createRange();
    range.selectNodeContents(hint);
    return {
      leftDiff: Math.abs(range.getBoundingClientRect().left - convLeft),
      gap: box.getBoundingClientRect().top - hint.getBoundingClientRect().bottom,
    };
  });
  expect(hintAlign.leftDiff).toBeLessThanOrEqual(1);
  expect(hintAlign.gap).toBeGreaterThanOrEqual(10);

  chatNet.storage = new Promise(() => {});
  await parts.host.locator("input[type=file]").setInputFiles([
    { name: "doc.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") },
    { name: "bad.html", mimeType: "text/html", buffer: Buffer.from("<p>x</p>") },
  ]);
  const trayAlign = await parts.host.locator(".panel").evaluate((panel) => {
    const convLeft = panel.querySelector(".message.visitor .bubble")!.getBoundingClientRect().left;
    const file = panel.querySelector(".tray .file")!;
    const fileStyle = getComputedStyle(file);
    const caption = panel.querySelector(".tray .field.words")!;
    const refused = panel.querySelector(".tray .refused li")!;
    const addBtn = panel.querySelector(".tray .text-button")!;
    const range = document.createRange();
    range.selectNodeContents(addBtn);
    return {
      borderTop: fileStyle.borderTopWidth,
      borderBottom: fileStyle.borderBottomWidth,
      fileDiff: Math.abs(file.getBoundingClientRect().left - convLeft),
      captionDiff: Math.abs(caption.getBoundingClientRect().left - convLeft),
      refusedDiff: Math.abs(refused.getBoundingClientRect().left - convLeft),
      addDiff: Math.abs(range.getBoundingClientRect().left - convLeft),
    };
  });
  expect(trayAlign).toMatchObject({ borderTop: "0px", borderBottom: "0px" });
  expect(trayAlign.fileDiff).toBeLessThanOrEqual(1);
  expect(trayAlign.captionDiff).toBeLessThanOrEqual(1);
  expect(trayAlign.refusedDiff).toBeLessThanOrEqual(1);
  expect(trayAlign.addDiff).toBeLessThanOrEqual(1);

  await parts.host.getByRole("button", { name: "Send 1 file" }).click();
  const bar = parts.host.getByRole("progressbar");
  await expect(bar).toBeVisible();
  const barStyle = await bar.evaluate((el) => {
    const s = getComputedStyle(el);
    return { height: s.height, borderTopWidth: s.borderTopWidth };
  });
  expect(barStyle).toEqual({ height: "3px", borderTopWidth: "0px" });
});
