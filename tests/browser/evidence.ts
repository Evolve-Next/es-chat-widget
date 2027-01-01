/**
 * Records screenshots, movement contact sheets and videos of Web chat from the built files on an invented lamp shop.
 * Usage: npm run build && node tests/browser/evidence.ts <folder> [name filter]
 */
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BrowserContextOptions, Locator, Page } from "@playwright/test";
import { chromium } from "@playwright/test";

import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import type { WireSettings } from "../../src/webchat/contract/index.ts";
import type { Scene } from "./evidence-extras.ts";
import { extraStates } from "./evidence-extras.ts";
import type { Chat, PageOptions, Visit } from "./harness.ts";
import { chat, startChat, visit } from "./harness.ts";
import { microphoneOptions, PROMPTS } from "./samples.ts";

const out = resolve(process.argv[2] ?? "test-results/evidence");
const filter = process.argv[3] ?? "";
mkdirSync(out, { recursive: true });

const DESKTOP: BrowserContextOptions = { viewport: { width: 1280, height: 800 } };
const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
};
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Invented lamp shop settings whose Visitor colour (#9A3412 terracotta) clearly differs from primary (#1E40AF blue). */
const SHOP_SETTINGS: WireSettings = {
  ...wireFixtures.default,
  appearance: {
    ...wireFixtures.default.appearance,
    name: "Loom & Brass",
    primary_color: "#1E40AF",
    visitor_bubble_color: "#9A3412",
    business_bubble_color: "#F5EFE6",
    color_scheme: "auto",
  },
  welcome: {
    message: "Hello! How can we help with your lamp order?",
    starters: ["Check delivery times", "Custom brass finishes", "Shade sizes & bulbs", "Returns & warranty"],
  },
  unavailable_message: "Our workshop is closed right now. Leave us a note on WhatsApp or check back soon.",
};

const SHOP_SVG = `<svg viewBox="0 0 360 280" width="360" height="280" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs><radialGradient id="glow" cx="50%" cy="48%" r="48%"><stop offset="0%" stop-color="#fde68a" stop-opacity=".75"/><stop offset="100%" stop-color="#fde68a" stop-opacity="0"/></radialGradient></defs>
  <rect width="360" height="280" rx="16" fill="var(--card-bg)"/>
  <circle cx="180" cy="130" r="115" fill="url(#glow)"/>
  <path d="M126 66h108l30 84H96Z" fill="#d97706"/>
  <rect x="174" y="150" width="12" height="72" rx="4" fill="#b45309"/>
  <ellipse cx="180" cy="226" rx="52" ry="10" fill="#78350f"/>
</svg>`;

const SHOP_BODY = `
<header class="shop-nav">
  <strong class="shop-brand">LOOM &amp; BRASS</strong>
  <nav><span>Table Lamps</span><span>Floor Lamps</span><span>Pendants</span><span>Workshop</span></nav>
</header>
<main class="shop-main">
  <section class="shop-hero">
    <div class="shop-copy">
      <p class="shop-eyebrow">NEW COLLECTION · HAND-TURNED OAK &amp; SPUN BRASS</p>
      <h1>Alder Table Lamp</h1>
      <p class="shop-desc">Turned from seasoned oak and paired with an unlacquered spun-brass stem and warm linen shade. Wired and tested in our studio.</p>
      <p class="shop-price">$240 <span>· Free 3–5 day delivery</span></p>
      <div class="shop-swatches"><span>Brushed Brass</span><span>Aged Bronze</span><span>Natural Oak</span></div>
      <button id="buy" class="shop-cta" type="button">Add to bag</button>
    </div>
    <div class="shop-art">${SHOP_SVG}</div>
  </section>
  <section class="shop-notes">
    <div><h2>Materials</h2><p>Solid FSC oak base, solid brass hardware, braided linen cord and warm LED bulb included.</p></div>
    <div><h2>Care</h2><p>Wipe gently with a dry cloth. Unlacquered brass deepens naturally over time.</p></div>
  </section>
</main>`;

const shopCss = (dark: boolean) => `
  :root {
    --page-bg: ${dark ? "#141518" : "#f8f4ee"};
    --page-ink: ${dark ? "#f3f1ec" : "#1f1d1a"};
    --page-muted: ${dark ? "#a8a29e" : "#625c53"};
    --page-line: ${dark ? "#2b2c31" : "#e5ddd1"};
    --card-bg: ${dark ? "#1e2026" : "#efe6d8"};
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page-bg); color: var(--page-ink); font: 16px/1.6 system-ui, -apple-system, sans-serif; }
  .shop-nav { display: flex; align-items: center; justify-content: space-between; padding: 18px 36px; border-bottom: 1px solid var(--page-line); }
  .shop-brand { letter-spacing: 0.14em; font-size: 14px; }
  .shop-nav nav { display: flex; gap: 24px; color: var(--page-muted); font-size: 14px; }
  .shop-main { max-width: 760px; padding: 36px; }
  .shop-hero { display: grid; grid-template-columns: 1fr 280px; gap: 32px; align-items: center; }
  .shop-eyebrow { margin: 0 0 10px; font-size: 12px; letter-spacing: 0.08em; color: var(--page-muted); }
  h1 { margin: 0 0 12px; font: 600 36px/1.15 Georgia, serif; }
  .shop-desc { margin: 0 0 18px; color: var(--page-muted); }
  .shop-price { margin: 0 0 16px; font-size: 20px; font-weight: 600; }
  .shop-price span { font-size: 14px; font-weight: 400; color: var(--page-muted); }
  .shop-swatches { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px; }
  .shop-swatches span { padding: 6px 12px; border: 1px solid var(--page-line); border-radius: 99px; font-size: 13px; }
  .shop-cta { padding: 12px 24px; border: 0; border-radius: 99px; background: var(--page-ink); color: var(--page-bg); font: 600 15px system-ui; }
  .shop-art svg { display: block; width: 100%; height: auto; }
  .shop-notes { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 36px; padding-top: 24px; border-top: 1px solid var(--page-line); }
  .shop-notes h2 { margin: 0 0 6px; font-size: 15px; }
  .shop-notes p { margin: 0; font-size: 14px; color: var(--page-muted); }
  @media (max-width: 720px) { .shop-nav nav { display: none; } .shop-main { padding: 20px; } .shop-hero, .shop-notes { grid-template-columns: 1fr; } }
`;

const shopPage = (dark: boolean, overrides: PageOptions = {}): PageOptions => ({
  settings: SHOP_SETTINGS,
  ...overrides,
  html: {
    body: SHOP_BODY,
    ...overrides.html,
    css: `${shopCss(dark)}\n${overrides.html?.css ?? ""}`,
  },
});

const open = async (parts: Chat) => {
  await parts.launcher.click();
  await parts.dialog.waitFor();
};
const say = async (parts: Chat, text: string, delay = 0) => {
  await parts.field.pressSequentially(text, { delay });
  await parts.send.click();
};

const baseStates: Record<string, Scene> = {
  closed: { act: async () => {} },
  "first-screen": { act: open },
  unavailable: {
    act: async (parts, _, { network }) => {
      network.api.business.isAvailable = false;
      await open(parts);
      await parts.unavailable.waitFor();
    },
  },
  "conversation-and-person": {
    act: async (_, page, { network }) => {
      const { api } = network;
      const parts = await startChat(page, network);
      api.say(api.lead, {
        type: "text",
        text: { body: "Hi! Our Alder table lamps ship in *3–5 business days*." },
        sender_name: "Maya",
      });
      api.say(api.lead, {
        type: "text",
        text: { body: "Would you like brushed brass or aged bronze?" },
        sender_name: "Maya",
      });
      await parts.received.nth(1).waitFor();
    },
  },
  "typing-cursor": {
    act: async (_, page, { network }) => {
      const parts = await startChat(page, network);
      network.api.signal(network.api.lead, { event: "typing.changed", data: { typing: true } });
      await parts.host.locator(".wait .stroke").waitFor();
    },
  },
  "waiting-hint": {
    act: async (_, page, { network }) => {
      const parts = await startChat(page, network);
      await parts.host.locator(".later").waitFor({ timeout: 9000 });
    },
  },
  "rate-limit": {
    act: async (_, page, { network }) => {
      const parts = await startChat(page, network);
      network.api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
      await say(parts, "One too many");
      await parts.host.locator(".hint").first().waitFor();
    },
  },
  verifying: {
    act: async (parts, _, { network }) => {
      network.api.business.needsVerification = true;
      network.verification = "is slow";
      await open(parts);
      await say(parts, "Hello");
      await parts.host.locator(".check").waitFor();
    },
  },
  "failed-verification": {
    act: async (parts, _, { network }) => {
      network.api.business.needsVerification = true;
      network.verification = "fails";
      await open(parts);
      await say(parts, "Hello");
      await parts.sent.locator(".failure").waitFor();
    },
  },
  offline: {
    act: async (_, page, { network }) => {
      const parts = await startChat(page, network);
      await page.context().setOffline(true);
      await say(parts, "Sent from a tunnel");
      await parts.strip.waitFor();
    },
  },
  expired: {
    act: async (_, page, { network }) => {
      const parts = await startChat(page, network);
      network.api.lead.lastMessageAt -= 31 * 86_400_000;
      await say(parts, "Is my lamp on its way?");
      await parts.host.locator(".ended").waitFor();
    },
  },
  outdated: {
    act: async (parts, _, { network }) => {
      network.api.refuseNext("GET /availability", "WIDGET_UPDATE_REQUIRED");
      await open(parts);
      await parts.host.locator(".outdated").waitFor();
    },
  },
  "reset-confirm": {
    act: async (_, page, { network }) => {
      const parts = await startChat(page, network);
      await parts.menuButton.click();
      await parts.menu.getByRole("menuitem", { name: "Start new chat" }).click();
      await parts.host.getByRole("alertdialog").waitFor();
    },
  },
  "rtl-arabic": {
    page: {
      settings: {
        ...wireFixtures.arabic,
        appearance: {
          ...wireFixtures.arabic.appearance,
          primary_color: "#1E40AF",
          visitor_bubble_color: "#9A3412",
          business_bubble_color: "#F5EFE6",
          color_scheme: "auto",
        },
      },
      html: { attributes: 'dir="rtl"' },
    },
    act: async (_, page, { network }) => {
      const parts = await startChat(page, network);
      network.api.say(network.api.lead, "أهلاً! مصابيح النحاس متوفرة للتوصيل خلال *ثلاثة أيام*.");
      await parts.received.last().waitFor();
    },
  },
};

const ALL_STATES: Record<string, Scene> = { ...baseStates, ...extraStates };

/** Four focused films requested by the spec: open, choose, wait, answer. */
const glide = async (page: Page, to: Locator) => {
  await to.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await to.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2, { steps: 18 });
  await pause(200);
  await page.mouse.click(x + width / 2, y + height / 2);
  await pause(750);
};

const films: Record<string, Scene> = {
  "film-open": {
    act: async (parts, page) => {
      await pause(500);
      await glide(page, parts.launcher);
      await pause(900);
      await glide(page, parts.close);
      await pause(600);
    },
  },
  "film-choose": {
    act: async (_, page, { network }) => {
      const { api } = network;
      const parts = await startChat(page, network);
      await pause(500);
      api.say(api.lead, PROMPTS.buttons);
      await parts.received.last().locator(".choice").first().waitFor();
      await pause(500);
      await glide(page, parts.received.last().getByRole("button", { name: "Basic" }));
      await pause(700);
      api.say(api.lead, PROMPTS.date);
      await parts.received.last().locator("button.day").first().waitFor();
      await pause(500);
      await glide(page, parts.received.last().getByRole("button", { name: /15,/ }));
      await pause(900);
    },
  },
  "film-wait": {
    act: async (parts, page) => {
      await glide(page, parts.launcher);
      await glide(page, parts.starters.nth(1));
      await parts.host.locator(".later").waitFor({ timeout: 9000 });
      await pause(1200);
    },
  },
  "film-answer": {
    act: async (parts, page, { network }) => {
      const { api } = network;
      await glide(page, parts.launcher);
      await glide(page, parts.starters.first());
      await pause(500);
      api.signal(api.lead, { event: "typing.changed", data: { typing: true } });
      await pause(1400);
      api.say(api.lead, {
        type: "text",
        text: { body: "Orders arrive within *3–5 business days* with free returns." },
        sender_name: "Maya",
      });
      await pause(1200);
    },
  },
};

/** Renders a 7-frame movement contact sheet (with paused animations scrubbed across 0..440 ms). */
const recordSheet = async (
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  name: string,
  contextOpts: BrowserContextOptions,
  setup: (parts: Chat, page: Page, visited: Visit) => Promise<() => Promise<void>>,
) => {
  const context = await browser.newContext(contextOpts);
  await context.addInitScript(() => {
    const orig = Element.prototype.animate;
    const ctrl = {
      pauseNew: false,
      anims: [] as Animation[],
      seekAll(ms: number) {
        for (const anim of this.anims)
          if (anim.playState === "paused" || anim.playState === "running") anim.currentTime = ms;
      },
      finishAll() {
        for (const anim of this.anims.splice(0))
          if (anim.playState === "paused" || anim.playState === "running") anim.finish();
      },
    };
    Element.prototype.animate = function (frames, options) {
      const anim = orig.call(this, frames, options);
      ctrl.anims.push(anim);
      if (ctrl.pauseNew) anim.pause();
      return anim;
    };
    Object.assign(window, { __animCtrl: ctrl });
  });
  const page = await context.newPage();
  const visited = await visit(page, shopPage(false));
  const parts = chat(page);
  await parts.launcher.waitFor();
  const trigger = await setup(parts, page, visited);
  await page.evaluate(() => (window as unknown as { __animCtrl: { finishAll(): void } }).__animCtrl.finishAll());
  await pause(80);
  const frames: string[] = [];
  frames.push((await page.screenshot()).toString("base64"));

  await page.evaluate(() => ((window as unknown as { __animCtrl: { pauseNew: boolean } }).__animCtrl.pauseNew = true));
  await trigger();
  await pause(60);
  for (const ms of [40, 100, 160, 240, 340]) {
    await page.evaluate(
      (t) => (window as unknown as { __animCtrl: { seekAll(ms: number): void } }).__animCtrl.seekAll(t),
      ms,
    );
    await pause(30);
    frames.push((await page.screenshot()).toString("base64"));
  }
  await page.evaluate(() => {
    const c = (window as unknown as { __animCtrl: { pauseNew: boolean; finishAll(): void } }).__animCtrl;
    c.pauseNew = false;
    c.finishAll();
  });
  await pause(80);
  frames.push((await page.screenshot()).toString("base64"));

  const sheetPage = await context.newPage();
  const vp = contextOpts.viewport!;
  const thumbW = Math.min(360, vp.width);
  const thumbH = Math.round((thumbW * vp.height) / vp.width);
  const cols = vp.width < 500 ? 7 : 4;
  const rows = Math.ceil(frames.length / cols);
  await sheetPage.setViewportSize({
    width: cols * thumbW + (cols + 1) * 12,
    height: rows * (thumbH + 24) + (rows + 1) * 12,
  });
  const labels = ["before", "40 ms", "100 ms", "160 ms", "240 ms", "340 ms", "landed"];
  await sheetPage.setContent(`
    <style>
      body{margin:0;padding:12px;background:#e7e5e4;font:600 13px/20px system-ui;display:grid;grid-template-columns:repeat(${cols},${thumbW}px);gap:12px}
      figure{margin:0;background:#fff;border-radius:6px;overflow:hidden;box-shadow:0 1px 4px rgb(0 0 0 / 15%)}
      img{display:block;width:${thumbW}px;height:${thumbH}px;object-fit:cover}
      figcaption{padding:2px 8px;color:#444}
    </style>
    ${frames.map((b64, i) => `<figure><img src="data:image/png;base64,${b64}"><figcaption>${labels[i]}</figcaption></figure>`).join("")}
  `);
  await sheetPage.screenshot({ path: join(out, `${name}.png`) });
  await context.close();
};

const browser = await chromium.launch(microphoneOptions("chromium"));

const check = (name: string, { errors, network }: Visit) => {
  const problems = [...errors, ...network.api.violations];
  if (problems.length) throw new Error(`${name}: ${problems.join("; ")}`);
};

const take = async (folder: string, name: string, viewport: BrowserContextOptions, dark: boolean, scene: Scene) => {
  const dir = join(out, folder);
  mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({ ...viewport, ...scene.context, reducedMotion: "reduce" });
  const page = await context.newPage();
  const visited = await visit(page, shopPage(dark, scene.page));
  const parts = chat(page);
  await parts.launcher.waitFor();
  await scene.act(parts, page, visited);
  await pause(300);
  await page.screenshot({ path: join(dir, `${name}.png`) });
  await context.close();
  check(`${folder}/${name}`, visited);
};

const recordFilm = async (name: string, scene: Scene) => {
  const folder = join(out, `.recording-${name}`);
  const context = await browser.newContext({
    ...DESKTOP,
    ...scene.context,
    recordVideo: { dir: folder, size: DESKTOP.viewport! },
  });
  const page = await context.newPage();
  const visited = await visit(page, shopPage(false, scene.page));
  await chat(page).launcher.waitFor();
  await scene.act(chat(page), page, visited);
  const video = await page.video()!.path();
  await context.close();
  renameSync(video, join(out, `${name}.webm`));
  rmSync(folder, { recursive: true });
  check(name, visited);
};

const jobs: (() => Promise<void>)[] = [];

// 1. Every state × {desktop, phone} × {light, dark}
for (const [vpName, vp] of [
  ["desktop", DESKTOP],
  ["phone", PHONE],
] as const) {
  for (const dark of [false, true]) {
    const folder = `${vpName}-${dark ? "dark" : "light"}`;
    for (const [name, scene] of Object.entries(ALL_STATES)) {
      if (`${folder}/${name}`.includes(filter)) {
        jobs.push(() => take(folder, name, vp, dark, scene));
      }
    }
  }
}

// 2. Films: open, choose, wait, answer
for (const [name, scene] of Object.entries(films)) {
  if (name.includes(filter)) jobs.push(() => recordFilm(name, scene));
}

// 3. Movement contact sheets (buttons, list, calendar, starters) on desktop and phone
const sheetSpecs: [string, (parts: Chat, page: Page, visited: Visit) => Promise<() => Promise<void>>][] = [
  [
    "starters",
    async (parts) => {
      await open(parts);
      return async () => parts.starters.nth(2).click();
    },
  ],
  [
    "buttons",
    async (_, page, { network }) => {
      const parts = await startChat(page, network);
      network.api.say(network.api.lead, PROMPTS.buttons);
      await parts.received.last().locator(".choice").first().waitFor();
      return async () => parts.received.last().getByRole("button", { name: "Basic" }).click();
    },
  ],
  [
    "list",
    async (_, page, { network }) => {
      const parts = await startChat(page, network);
      network.api.say(network.api.lead, PROMPTS.list);
      await parts.received.last().locator(".choice").first().waitFor();
      return async () =>
        parts.received
          .last()
          .getByRole("button", { name: /Returns/ })
          .click();
    },
  ],
  [
    "calendar",
    async (_, page, { network }) => {
      const parts = await startChat(page, network);
      network.api.say(network.api.lead, PROMPTS.date);
      await parts.received.last().locator("button.day").first().waitFor();
      return async () => parts.received.last().getByRole("button", { name: /15,/ }).click();
    },
  ],
];
for (const [kind, setup] of sheetSpecs) {
  for (const [vpName, vp] of [
    ["desktop", DESKTOP],
    ["phone", PHONE],
  ] as const) {
    const sheetName = `sheet-${kind}-${vpName}`;
    if (sheetName.includes(filter)) jobs.push(() => recordSheet(browser, sheetName, vp, setup));
  }
}

const failed: unknown[] = [];
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job().catch((error: unknown) => failed.push(error));
};
try {
  await Promise.all([1, 2, 3, 4].map(worker));
} finally {
  await browser.close();
}
for (const error of failed) console.error(error);
console.info(`Evidence in ${out} (${failed.length} failed)`);
process.exitCode = failed.length ? 1 : 0;
