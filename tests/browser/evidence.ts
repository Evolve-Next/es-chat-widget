/**
 * Records screenshots and videos of Web chat from the built files, for a pull request.
 * Usage: npm run build && node tests/browser/evidence.ts <folder>
 */
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BrowserContextOptions, Locator, Page } from "@playwright/test";
import { chromium } from "@playwright/test";

import type { Chat, PageOptions } from "./harness.ts";
import { chat, HOSTILE_CSS, visit } from "./harness.ts";

const out = resolve(process.argv[2] ?? "test-results/evidence");
mkdirSync(out, { recursive: true });

const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const open = async (parts: Chat) => {
  await parts.launcher.click();
  await parts.dialog.waitFor();
};
const refuse = async (parts: Chat) => {
  await open(parts);
  await parts.field.fill("Do you ship to Goa?");
  await parts.send.click();
  await parts.unavailable.waitFor();
};

interface Shot {
  context?: BrowserContextOptions;
  page?: PageOptions;
  act?: (parts: Chat, page: Page) => Promise<unknown>;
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
};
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
      // Playwright has no on-screen keyboard: shrink the visual viewport as one does
      await page.evaluate(() => {
        Object.defineProperty(window.visualViewport, "height", { configurable: true, get: () => 460 });
        window.visualViewport!.dispatchEvent(new Event("resize"));
      });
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
};

const browser = await chromium.launch();

const take = async (name: string, { context: options = DESKTOP, page: pageOptions, act }: Shot) => {
  const context = await browser.newContext({ ...DESKTOP, ...options });
  const page = await context.newPage();
  const { errors } = await visit(page, pageOptions);
  const parts = chat(page);
  if (!pageOptions?.whatsapp) await parts.launcher.waitFor();
  await act?.(parts, page);
  await pause(900);
  await page.screenshot({ path: join(out, `${name}.png`) });
  await context.close();
  if (errors.length) throw new Error(`${name}: ${errors.join("; ")}`);
};

const record = async (name: string, { context: options = DESKTOP, page: pageOptions, act }: Shot) => {
  const folder = join(out, `.recording-${name}`);
  const size = { ...DESKTOP, ...options }.viewport!;
  const context = await browser.newContext({ ...DESKTOP, ...options, recordVideo: { dir: folder, size } });
  await context.addInitScript(recordingAid);
  const page = await context.newPage();
  await visit(page, pageOptions);
  await act?.(chat(page), page);
  const video = await page.video()!.path();
  await context.close();
  renameSync(video, join(out, `${name}.webm`));
  rmSync(folder, { recursive: true });
};

// A few at a time, so that the recordings stay smooth
const jobs = [
  ...Object.entries(videos).map(
    ([name, shot]) =>
      () =>
        record(name, shot),
  ),
  ...Object.entries(shots).map(
    ([name, shot]) =>
      () =>
        take(name, shot),
  ),
];
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job();
};
try {
  await Promise.all([1, 2, 3, 4].map(worker));
} finally {
  await browser.close();
}
console.info(`Evidence in ${out}`);
