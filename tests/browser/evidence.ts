/**
 * Records screenshots and videos of Web chat from the built files, for a pull request.
 * Usage: npm run build && node tests/browser/evidence.ts <folder> [part of the names to record, such as "chat-"]
 */
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BrowserContextOptions, Locator, Page } from "@playwright/test";
import { chromium } from "@playwright/test";

import { extraShots, extraVideos } from "./evidence-extras.ts";
import type { Chat, PageOptions, Visit } from "./harness.ts";
import { chat, embedCode, HOSTILE_CSS, SITE, startChat, visit } from "./harness.ts";
import { microphoneOptions } from "./samples.ts";

const out = resolve(process.argv[2] ?? "test-results/evidence");
mkdirSync(out, { recursive: true });

const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const open = async (parts: Chat) => {
  await parts.launcher.click();
  await parts.dialog.waitFor();
};
const refuse = async (parts: Chat, _: Page, { network }: Visit) => {
  network.api.business.isAvailable = false;
  await open(parts);
  await parts.field.fill("Do you ship to Goa?");
  await parts.send.click();
  await parts.unavailable.waitFor();
};
const say = async (parts: Chat, text: string, delay = 0) => {
  await parts.field.pressSequentially(text, { delay });
  await parts.send.click();
};
/** A few messages back and forth. */
const talk = async (_: Chat, page: Page, { network }: Visit) => {
  const { api } = network;
  const parts = await startChat(page, network);
  const send = async (text: string) => {
    await parts.field.fill(text);
    await parts.send.click();
    await parts.sent.last().getByText("Sent").waitFor();
    api.receipt(api.lead, "read", api.lead.messages.at(-1)!.id);
  };
  api.say(api.lead, "Hi! How can we help you?");
  await send("Do you ship to Goa? I need *two* lamps by Friday.");
  api.say(api.lead, "Yes, in _three to five days_.\nSee https://example.com/shipping 📦");
  await send("Great, thanks!");
  api.react(api.lead, api.lead.messages.at(-1)!.id, "👍");
  await parts.sent.last().locator(".reaction").waitFor();
};
/** The business writes: "is typing" first. */
const answer = async ({ network: { api } }: Visit, text: string) => {
  for (let wait = 0; !api.leads.length && wait < 100; wait++) await pause(50);
  api.signal(api.lead, { event: "typing.changed", data: { typing: true } });
  await pause(1400);
  api.say(api.lead, text);
};
/** An on-screen keyboard, which Playwright does not have: shrinks the visual viewport as one does. */
const keyboard = (page: Page) =>
  page.evaluate(() => {
    const height = window.innerHeight - 320;
    Object.defineProperty(window.visualViewport, "height", { configurable: true, get: () => height });
    window.visualViewport!.dispatchEvent(new Event("resize"));
    // Drawn, so that the picture shows what is behind it
    const keys = document.createElement("div");
    keys.style.cssText =
      "position:fixed;left:0;right:0;bottom:0;height:320px;z-index:2147483647;background:#cbd5e1;color:#475569;display:grid;place-items:center;font:16px system-ui";
    keys.textContent = "On-screen keyboard (drawn by the test)";
    document.documentElement.append(keys);
  });
const newChat = async (parts: Chat) => {
  await parts.menuButton.click();
  await parts.menu.getByRole("menuitem", { name: "Start new chat" }).click();
};
/** The page comes into view, which asks for the unread count at once instead of within 30 seconds. */
const lookAtPage = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

interface Shot {
  context?: BrowserContextOptions;
  page?: PageOptions;
  act?: (parts: Chat, page: Page, visited: Visit) => Promise<unknown>;
}

const shots: Record<string, Shot> = {
  "01-closed": {},
  "02-open": { act: open },
  "03-menu": { act: async (parts) => (await open(parts), parts.menuButton.click()) },
  "04-unavailable": { act: refuse },
  "05-left-side": { page: { settings: "full" }, act: open },
  "06-rtl": { page: { settings: "arabic", html: { attributes: 'dir="rtl"' } }, act: open },
  "07-hostile-css": { page: { html: { css: HOSTILE_CSS } }, act: open },
  "08-phone-open": { context: PHONE, act: open },
  "09-phone-closed": { context: PHONE },
  "10-phone-unavailable": { context: PHONE, act: refuse },
  "11-phone-long-text": { context: PHONE, page: { settings: "long-text" }, act: open },
  "12-beside-whatsapp-closed": { page: { whatsapp: "right" }, act: (_, page) => theirs(page).waitFor() },
  "13-beside-whatsapp-open": {
    page: { whatsapp: "right" },
    act: async (parts, page) => (await theirs(page).waitFor(), open(parts)),
  },
  "14-beside-whatsapp-theirs-open": {
    page: { whatsapp: "right" },
    act: async (parts, page) => {
      await parts.launcher.waitFor();
      await theirs(page).click();
      await parts.launcher.waitFor({ state: "hidden" });
    },
  },
  "15-beside-whatsapp-nudge": {
    page: { whatsapp: "right", whatsappNudge: true },
    act: (_, page) => page.locator(".es-notification-bubble").waitFor(),
  },
  "16-light-brand-colour": { page: { settings: "light-colour" }, act: open },
  "17-formatted-welcome": { page: { settings: "formatted" }, act: open },
  "18-white-label": { page: { settings: "white_label", cdn: "https://cdn.msgmaker.in" }, act: open },
  "19-business-picture": { page: { settings: "decision_example" }, act: open },
  "20-forced-colours": { context: { forcedColors: "active" }, act: open },

  "chat-01-conversation": { act: talk },
  "chat-02-starter-tapped": {
    act: async (parts, _, visited) => {
      await open(parts);
      await parts.starters.first().click();
      await parts.sent.getByText("Sent").waitFor();
      visited.network.api.say(visited.network.api.lead, "Plans start at ₹999 a month.");
    },
  },
  "chat-03-unread-badge": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      await parts.close.click();
      for (const text of ["One more thing", "We open at 10", "See you then"])
        visited.network.api.say(visited.network.api.lead, text);
      await lookAtPage(page);
      await parts.badge.getByText("3").waitFor();
    },
  },
  "chat-04-menu": { act: async (parts, page, visited) => (await talk(parts, page, visited), parts.menuButton.click()) },
  "chat-05-reset-question": { act: async (parts, page, visited) => (await talk(parts, page, visited), newChat(parts)) },
  "chat-06-expired": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      visited.network.api.lead.lastMessageAt -= 31 * 86_400_000;
      await say(parts, "Is my order on its way?");
      await parts.host.locator(".ended").waitFor();
    },
  },
  "chat-07-unavailable": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      visited.network.api.business.isAvailable = false;
      await say(parts, "And to Mumbai?");
      await parts.unavailable.waitFor();
    },
  },
  "chat-08-rate-limit": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      visited.network.api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
      await say(parts, "One too many");
      await parts.host.locator(".hint").first().waitFor();
    },
  },
  "chat-09-failed-verification": {
    act: async (parts, _, { network }) => {
      network.api.business.needsVerification = true;
      network.verification = "fails";
      await open(parts);
      await say(parts, "Hello");
      await parts.sent.locator(".failure").waitFor();
    },
  },
  "chat-10-verifying": {
    act: async (parts, _, { network }) => {
      network.api.business.needsVerification = true;
      network.verification = "is slow";
      await open(parts);
      await say(parts, "Hello");
      await parts.host.locator(".hint").first().waitFor();
    },
  },
  "chat-11-offline": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      await page.context().setOffline(true);
      await say(parts, "Sent from a tunnel");
    },
  },
  "chat-12-reconnecting": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      visited.network.goDown();
      await parts.strip.getByText("Reconnecting").waitFor();
    },
  },
  "chat-13-news-below": {
    act: async (parts, page, visited) => {
      const { api } = visited.network;
      await talk(parts, page, visited);
      for (let index = 1; index <= 12; index++) api.say(api.lead, `Offer ${index}: 10% off lamps`);
      await parts.received.getByText("Offer 12").waitFor();
      await parts.host.locator(".conversation").evaluate((view) => (view.scrollTop = 200));
      await pause(200);
      for (const text of ["Are you there?", "No hurry", "We are here until 7"]) api.say(api.lead, text);
      await parts.jump.waitFor();
    },
  },
  "chat-14-storage-blocked": {
    act: async (parts, page, visited) => {
      await page.addInitScript(() => Object.defineProperty(window, "localStorage", { value: null }));
      await page.reload();
      await talk(parts, page, visited);
    },
  },
  "chat-15-incomplete-reset": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      visited.network.isUp = false;
      await newChat(parts);
      await parts.host.getByRole("button", { name: "Start new chat" }).click();
      await parts.host.locator(".incomplete").waitFor();
    },
  },
  "chat-16-update-required": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      visited.network.api.refuseNext("POST /messages", "WIDGET_UPDATE_REQUIRED");
      await say(parts, "Hello?");
      await parts.host.locator(".outdated").waitFor();
    },
  },
  "chat-17-too-long": { act: async (parts) => (await open(parts), parts.field.fill("lamp ".repeat(830) + "!")) },
  "chat-18-rtl": {
    page: { settings: "arabic", html: { attributes: 'dir="rtl"' } },
    act: async (_, page, { network }) => {
      const parts = await startChat(page, network);
      const { api } = network;
      api.say(api.lead, "أهلا! نعم، نوصل إلى كل مكان خلال *ثلاثة أيام*.");
      await parts.field.fill("شكرا لكم");
      await parts.send.click();
      api.say(api.lead, "Order no. 4711 is on its way.");
      await parts.received.last().getByText("4711").waitFor();
    },
  },
  "chat-19-phone-keyboard": {
    context: PHONE,
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      await parts.field.tap();
      await keyboard(page);
      await parts.field.fill("One last question");
    },
  },
  "chat-20-light-brand-colour": { page: { settings: "light-colour" }, act: talk },
  "chat-21-forced-colours": { context: { forcedColors: "active" }, act: talk },
  "chat-22-zoom-200": { context: { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 }, act: talk },
  "chat-23-ended-beside-the-next": {
    act: async (parts, page, visited) => {
      const { network } = visited;
      await talk(parts, page, visited);
      const other = await page.context().newPage();
      await visit(other, { network });
      const there = chat(other);
      await open(there);
      await there.sent.last().waitFor();
      network.api.lead.lastMessageAt -= 31 * 86_400_000;
      await say(parts, "Is my order on its way?");
      await there.host.getByRole("button", { name: "Start new chat" }).click();
      await say(there, "Hello again");
      await there.sent.getByText("Sent").waitFor();
      network.api.say(network.api.leads[1]!, "Welcome back! How can we help?");
      await parts.received.getByText("Welcome back").waitFor();
      await page.bringToFront();
    },
  },
  "chat-24-ended-and-outdated": {
    act: async (parts, page, visited) => {
      const { api } = visited.network;
      await talk(parts, page, visited);
      api.lead.lastMessageAt -= 31 * 86_400_000;
      api.refuseNext("GET /availability", "WIDGET_UPDATE_REQUIRED");
      await say(parts, "Is my order on its way?");
      await parts.host.locator(".outdated").waitFor();
    },
  },
};
Object.assign(shots, extraShots);
const theirs = (page: Page) => page.locator(".es-chat-iconButton");

/** Draws the mouse and the pressed key on the customer's page: a headless recording shows neither. */
const recordingAid = () => {
  document.addEventListener("DOMContentLoaded", () => {
    const aid = document.createElement("recording-aid");
    aid.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;font:600 20px system-ui";
    const dot = document.createElement("i");
    dot.style.cssText =
      "position:absolute;width:22px;height:22px;margin:-11px;border-radius:50%;background:#e11d4899;border:2px solid #fff;display:none";
    const key = document.createElement("b");
    key.style.cssText =
      "position:absolute;left:24px;bottom:24px;padding:8px 14px;border-radius:8px;background:#111;color:#fff";
    key.hidden = true;
    aid.append(dot, key);
    document.documentElement.append(aid);
    window.addEventListener(
      "mousemove",
      (event) => Object.assign(dot.style, { display: "block", left: `${event.clientX}px`, top: `${event.clientY}px` }),
      true,
    );
    Object.assign(window, { showKey: (name: string) => ((key.hidden = false), (key.textContent = name)) });
  });
};

const glide = async (page: Page, to: Locator) => {
  const { x, y, width, height } = (await to.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2, { steps: 25 });
  await pause(250);
  await page.mouse.click(x + width / 2, y + height / 2);
  await pause(900);
};

const videos: Record<string, Shot> = {
  "mouse-open-close": {
    act: async (parts, page) => {
      await page.mouse.move(500, 300);
      await glide(page, parts.launcher);
      await glide(page, parts.menuButton);
      await glide(page, parts.menuButton);
      await glide(page, parts.starters.first());
      await pause(800);
      await glide(page, parts.close);
      await glide(page, parts.launcher);
      await glide(page, parts.close);
    },
  },
  "keyboard-only": {
    act: async (parts, page) => {
      const press = async (key: string) => {
        await page.evaluate((name) => (window as unknown as { showKey(name: string): void }).showKey(name), key);
        await page.keyboard.press(key);
        await pause(550);
      };
      await parts.launcher.waitFor();
      await page.locator("#buy").focus();
      for (const key of ["Tab", "Enter"]) await press(key);
      await page.keyboard.type("Do you ship to Goa?", { delay: 60 });
      await press("Enter");
      for (let step = 0; step < 9; step++) await press("Shift+Tab");
      for (const key of ["Enter", "ArrowDown", "ArrowDown", "Escape", "Escape"]) await press(key);
    },
  },
  phone: {
    context: { ...PHONE, deviceScaleFactor: 1 },
    page: { settings: "long-text" },
    act: async (parts, page) => {
      await parts.launcher.waitFor();
      await pause(700);
      await parts.launcher.tap();
      await pause(1000);
      await parts.starters.last().scrollIntoViewIfNeeded();
      await pause(900);
      await parts.field.tap();
      await keyboard(page);
      await parts.field.pressSequentially("Do you ship to Goa?", { delay: 60 });
      await pause(700);
      await parts.send.tap();
      await pause(1200);
      await parts.close.tap();
      await pause(900);
    },
  },
  "beside-whatsapp": {
    page: { whatsapp: "right" },
    act: async (parts, page) => {
      await theirs(page).waitFor();
      await parts.launcher.waitFor();
      await page.mouse.move(700, 300);
      await glide(page, parts.launcher);
      await glide(page, theirs(page));
      await pause(900);
      await glide(page, page.locator(".es-chat-dismiss"));
      await glide(page, parts.launcher);
      await glide(page, parts.close);
    },
  },

  "chat-first-message": {
    act: async (parts, page, visited) => {
      const { api } = visited.network;
      await page.mouse.move(500, 300);
      await glide(page, parts.launcher);
      await say(parts, "Do you ship to Goa?", 50);
      await parts.sent.getByText("Sent").waitFor();
      await pause(900);
      api.receipt(api.lead, "delivered", api.lead.messages[0]!.id);
      await pause(700);
      api.receipt(api.lead, "read", api.lead.messages[0]!.id);
      await answer(visited, "Yes, in *three to five days*. See https://example.com/shipping 📦");
      await pause(1200);
      await say(parts, "Great, thanks!", 50);
      await pause(700);
      api.react(api.lead, api.lead.messages.at(-1)!.id, "👍");
      await pause(1500);
    },
  },
  "chat-starter": {
    act: async (parts, page, visited) => {
      await page.mouse.move(500, 300);
      await glide(page, parts.launcher);
      await glide(page, parts.starters.first());
      await answer(visited, "Plans start at ₹999 a month.");
      await pause(1500);
    },
  },
  "chat-two-tabs": {
    page: { embeds: 0 },
    act: async (_, page, { network }) => {
      const side = (name: string) => `<iframe title="${name}" src="/tab"></iframe>`;
      const css = "body{margin:0;display:flex;height:100vh}iframe{flex:1;border:0;border-inline-end:2px solid #333}";
      await page.route(`${SITE}tab`, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><title>Acme Store</title><h1 style="font:600 24px system-ui;margin:24px">Acme Store</h1>${embedCode()}`,
        }),
      );
      await page.route(`${SITE}both`, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><style>${css}</style>${side("one")}${side("two")}`,
        }),
      );
      await page.goto(`${SITE}both`);
      const [one, two] = ["one", "two"].map((name) => chat(page.frameLocator(`iframe[title=${name}]`)));
      await page.mouse.move(300, 300);
      await glide(page, one!.launcher);
      await glide(page, two!.launcher);
      await one!.field.fill("Written on the left");
      await two!.field.fill("Written on the right");
      await Promise.all([one!.send.click(), two!.send.click()]);
      await two!.sent.last().getByText("Sent").waitFor();
      await pause(1200);
      network.api.say(network.api.lead, "One chat, in both tabs.");
      await pause(1500);
      await glide(page, two!.menuButton);
      await glide(page, two!.menu.getByRole("menuitem", { name: "Start new chat" }));
      await glide(page, two!.host.getByRole("button", { name: "Start new chat" }));
      await pause(1500);
    },
  },
  "chat-lost-network": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      await pause(800);
      await page.context().setOffline(true);
      await pause(900);
      await say(parts, "Sent from a tunnel", 50);
      await pause(1800);
      await page.context().setOffline(false);
      await parts.sent.last().getByText("Sent").waitFor();
      await answer(visited, "Got it!");
      await pause(1000);
      visited.network.goDown();
      await parts.strip.getByText("Reconnecting").waitFor();
      await pause(1200);
      visited.network.api.say(visited.network.api.lead, "Written while you were away.");
      visited.network.isUp = true;
      await parts.received.last().getByText("while you were away").waitFor();
      await pause(1500);
    },
  },
  "chat-unread-badge": {
    act: async (parts, page, visited) => {
      const { api } = visited.network;
      await talk(parts, page, visited);
      await glide(page, parts.close);
      api.say(api.lead, "One more thing: we are closed on Sunday.");
      await lookAtPage(page);
      await parts.badge.getByText("1").waitFor();
      await pause(800);
      api.say(api.lead, "Shall we send the lamps on Monday?");
      await lookAtPage(page);
      await parts.badge.getByText("2").waitFor();
      await pause(800);
      await page.reload();
      await parts.badge.getByText("2").waitFor();
      await pause(1200);
      await glide(page, parts.launcher);
      await pause(1200);
      await glide(page, parts.close);
    },
  },
  "chat-reset": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      const item = parts.menu.getByRole("menuitem", { name: "Start new chat" });
      const question = parts.host.getByRole("alertdialog");
      for (const choice of ["Cancel", "Start new chat"]) {
        await glide(page, parts.menuButton);
        await glide(page, item);
        await glide(page, question.getByRole("button", { name: choice }));
      }
      await pause(1200);
    },
  },
  "chat-expired": {
    act: async (parts, page, visited) => {
      const { api } = visited.network;
      await talk(parts, page, visited);
      api.lead.lastMessageAt -= 31 * 86_400_000;
      await say(parts, "Is my order on its way?", 50);
      await pause(1800);
      await glide(page, parts.host.getByRole("button", { name: "Send in a new chat" }));
      await pause(1500);
    },
  },
  "chat-unavailable": {
    act: async (parts, page, visited) => {
      const { api } = visited.network;
      await talk(parts, page, visited);
      api.business.isAvailable = false;
      await say(parts, "And to Mumbai?", 50);
      await parts.unavailable.waitFor();
      await pause(1200);
      const again = parts.unavailable.getByRole("button", { name: "Try again" });
      await glide(page, again);
      api.business.isAvailable = true;
      await glide(page, again);
      await glide(page, parts.sent.last().getByRole("button", { name: "Try again" }));
      await pause(1200);
    },
  },
  "chat-rate-limit": {
    act: async (parts, page, visited) => {
      await talk(parts, page, visited);
      visited.network.api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
      await say(parts, "One too many", 50);
      await pause(1500);
      await say(parts, "A draft that waits", 50);
      await parts.sent.last().getByText("Sent").waitFor();
      await pause(800);
      await glide(page, parts.send);
      await pause(1200);
    },
  },
  "chat-failed-verification": {
    act: async (parts, page, { network }) => {
      network.api.business.needsVerification = true;
      network.verification = "fails";
      await glide(page, parts.launcher);
      await say(parts, "Do you ship to Goa?", 50);
      await parts.sent.locator(".failure").waitFor();
      await pause(1800);
      network.verification = "passes";
      await glide(page, parts.sent.getByRole("button", { name: "Try again" }));
      await pause(1500);
    },
  },
  "chat-rtl": {
    page: { settings: "arabic", html: { attributes: 'dir="rtl"' } },
    act: async (parts, page, visited) => {
      await glide(page, parts.launcher);
      await glide(page, parts.starters.first());
      await answer(visited, "أهلا! تبدأ الأسعار من *999* روبية.");
      await pause(1000);
      await say(parts, "شكرا لكم", 80);
      await answer(visited, "Order no. 4711 is on its way.");
      await pause(1500);
    },
  },
  "chat-phone": {
    context: { ...PHONE, deviceScaleFactor: 1 },
    act: async (parts, page, visited) => {
      await pause(600);
      await parts.launcher.tap();
      await pause(900);
      await parts.starters.first().tap();
      await answer(visited, "Plans start at ₹999 a month. How many people are you?");
      await pause(900);
      await parts.field.tap();
      await keyboard(page);
      await pause(900);
      await parts.field.pressSequentially("Twelve, in two shops", { delay: 50 });
      await parts.send.tap();
      await answer(visited, "Then the *Team* plan fits.");
      await pause(1500);
    },
  },
};

Object.assign(videos, extraVideos);

const browser = await chromium.launch(microphoneOptions("chromium"));

const check = (name: string, { errors, network }: Visit) => {
  const problems = [...errors, ...network.api.violations];
  if (problems.length) throw new Error(`${name}: ${problems.join("; ")}`);
};

const take = async (name: string, { context: options = DESKTOP, page: pageOptions, act }: Shot) => {
  const context = await browser.newContext({ ...DESKTOP, ...options });
  const page = await context.newPage();
  const visited = await visit(page, pageOptions);
  const parts = chat(page);
  if (!pageOptions?.whatsapp) await parts.launcher.waitFor();
  await act?.(parts, page, visited);
  await pause(900);
  await page.screenshot({ path: join(out, `${name}.png`) });
  await context.close();
  check(name, visited);
};

const record = async (name: string, { context: options = DESKTOP, page: pageOptions, act }: Shot) => {
  const folder = join(out, `.recording-${name}`);
  const size = { ...DESKTOP, ...options }.viewport!;
  const context = await browser.newContext({ ...DESKTOP, ...options, recordVideo: { dir: folder, size } });
  await context.addInitScript(recordingAid);
  const page = await context.newPage();
  const visited = await visit(page, pageOptions);
  await act?.(chat(page), page, visited);
  const video = await page.video()!.path();
  await context.close();
  renameSync(video, join(out, `${name}.webm`));
  rmSync(folder, { recursive: true });
  check(name, visited);
};

// A few at a time, so that the recordings stay smooth
const wanted = ([name]: [string, Shot]) => name.includes(process.argv[3] ?? "");
const jobs = [
  ...Object.entries(videos)
    .filter(wanted)
    .map(
      ([name, shot]) =>
        () =>
          record(name, shot),
    ),
  ...Object.entries(shots)
    .filter(wanted)
    .map(
      ([name, shot]) =>
        () =>
          take(name, shot),
    ),
];
const failed: unknown[] = [];
const worker = async () => {
  // One that fails must not cost the others
  for (let job = jobs.shift(); job; job = jobs.shift()) await job().catch((error: unknown) => failed.push(error));
};
try {
  await Promise.all([1, 2, 3, 4].map(worker));
} finally {
  await browser.close();
}
for (const error of failed) console.error(error);
console.info(`Evidence in ${out}`);
process.exitCode = failed.length ? 1 : 0;
