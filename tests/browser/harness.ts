import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { FrameLocator, Locator, Page, Route } from "@playwright/test";
import { expect } from "@playwright/test";

import { fixtures as whatsappFixtures } from "../../src/dev/fixtures.ts";
import type { WireFixtureName } from "../../src/webchat/contract/fixtures.ts";
import { answerSettings } from "../../src/webchat/contract/fixtures.ts";
import type { WireSettings } from "../../src/webchat/contract/index.ts";
import { API, Network, WIDGET_KEY } from "./network.ts";

export const SITE = "https://shop.example.com/";
export const CDN = { easysocial: "https://cdn.easysocial.in", msgmaker: "https://cdn.msgmaker.in" };
export { API };
const SETTINGS_URL = `${API}/api/v1/webchat/settings`;

const hosting = new URL("../../hosting/", import.meta.url);

/** A small but real-looking shop page, with something to click, type in and scroll. */
const ARTICLE = `
  <header><a href="#main">Acme Store</a> <label>Search <input id="search" type="search"></label></header>
  <main id="main"><h1>Handmade lamps</h1>
  ${"<p>Every lamp is turned, wired and tested in our workshop. Delivery takes three to five days, and returns are free.</p>".repeat(14)}
  <p><button id="buy" type="button">Add to cart</button></p></main>`;

const BASE_CSS = `body{font:16px/1.6 Georgia,serif;margin:0;color:#222;background:#faf7f2}
  header{display:flex;gap:24px;align-items:center;padding:16px 32px;border-bottom:1px solid #ddd}
  main{max-width:640px;padding:16px 32px}`;

export interface PageOptions {
  /** Which settings the API returns, a sample or your own, or how it answers instead. */
  settings?: WireFixtureName | WireSettings;
  api?: (route: Route, call: number) => Promise<unknown>;
  /** Another widget key than the usual one, and the `scope` that the settings give it. */
  widgetKey?: string;
  scope?: string;
  /** The Visitor API behind the page. Its own by default; pages that are tabs of one browser share one. */
  network?: Network;
  cdn?: string;
  /** Put the WhatsApp widget on the page too, in this corner. */
  whatsapp?: "left" | "right";
  /** True for 0 s delay, or a delay in seconds. */
  whatsappNudge?: boolean | number;
  /** Which script tag comes first. */
  whatsappFirst?: boolean;
  html?: { attributes?: string; css?: string; head?: string; body?: string };
  /** Content-Security-Policy of the customer's page. */
  csp?: string;
  /** Script tags for Web chat; one by default. */
  embeds?: number;
  /** Status of app.js by request number, to make it fail. */
  appStatus?: (call: number) => number;
  /** Custom handler for app.js requests. */
  app?: (route: Route, call: number) => Promise<unknown>;
  /** Custom handler for WhatsApp widget config requests. */
  whatsappApi?: (route: Route) => Promise<unknown>;
}

export interface Visit {
  /** Every request the page made, except the page itself. */
  requests: string[];
  /** Uncaught errors and unhandled rejections on the page. */
  errors: string[];
  console: string[];
  network: Network;
}

export const newNetwork = () => new Network(new URL(SITE).origin);

export const embedCode = (cdn = CDN.easysocial, widgetKey = WIDGET_KEY) =>
  `<script src="${cdn}/webchat/v1/chat.js" data-widget-key="${widgetKey}" async></script>`;

/**
 * For tests that need Web chat to start while the page still waits for its own scripts. WebKit holds an `async` script
 * back until those have run, so there only a blocking tag starts that early.
 */
export const earlyEmbed = (browserName: string) =>
  browserName === "webkit" ? embedCode().replace(" async", "") : embedCode();

/** Opens the customer's page. Everything it asks for is answered here; a request nobody expects is recorded and fails. */
export const visit = async (page: Page, options: PageOptions = {}): Promise<Visit> => {
  const { settings = "default", cdn = CDN.easysocial, html = {}, embeds = 1, network = newNetwork() } = options;
  const visited: Visit = { requests: [], errors: [], console: [], network };
  page.on("pageerror", (error) => visited.errors.push(String(error)));
  page.on("console", (message) => visited.console.push(message.text()));

  const nudgeAttr =
    options.whatsappNudge !== undefined && options.whatsappNudge !== false
      ? ` data-nudge="${options.whatsappNudge === true ? 0 : options.whatsappNudge}" data-nudge-text="Hey there! Need assistance?"`
      : "";
  const whatsappTag = options.whatsapp
    ? `<script src="${cdn}/es.chat.min.js?t=${options.whatsapp === "left" ? "left" : "default"}"${nudgeAttr}></script>`
    : "";
  const tags = [whatsappTag, embedCode(cdn, options.widgetKey).repeat(embeds)];
  if (options.whatsappFirst === false) tags.reverse();
  const document = `<!doctype html><html lang="en" ${html.attributes ?? ""}><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>Acme Store</title><link rel="icon" href="data:,">
    <style>${BASE_CSS}${html.css ?? ""}</style>${html.head ?? ""}</head><body>${html.body ?? ARTICLE}${tags.join("\n")}</body></html>`;

  await network.routeSockets(page, new URL(SITE).origin);
  let apiCalls = 0;
  let appCalls = 0;
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === SITE) {
      const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" };
      if (options.csp) headers["content-security-policy"] = options.csp;
      return route.fulfill({ headers, body: document });
    }
    // Playwright WebKit offers `blob:` too, although nothing goes over the network
    if (url.protocol === "data:" || url.protocol === "blob:") return route.fallback();
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "X-Widget-Key",
    };
    if (request.method() === "OPTIONS") return network.answer(route);
    visited.requests.push(url.href);

    if (Object.values(CDN).includes(url.origin)) {
      const isApp = url.pathname.endsWith("/app.js");
      if (isApp && options.app) return options.app(route, ++appCalls);
      const status = isApp ? (options.appStatus?.(++appCalls) ?? 200) : 200;
      if (status !== 200) return route.fulfill({ status, headers: cors, body: "" });
      const type = url.pathname.endsWith(".css") ? "text/css" : "text/javascript";
      return route.fulfill({
        headers: { ...cors, "content-type": `${type}; charset=utf-8` },
        body: readFileSync(new URL(url.pathname.slice(1), hosting)),
      });
    }
    if (url.href === SETTINGS_URL) {
      if (options.api) return options.api(route, ++apiCalls);
      const answer =
        typeof settings === "string" ? answerSettings(settings) : { ...answerSettings("default"), payload: settings };
      if (options.scope) answer.payload = { ...answer.payload, scope: options.scope };
      return route.fulfill({ status: answer.status, headers: cors, json: answer });
    }
    if (url.origin === API && url.pathname === "/api/v1/whatsapp-widget/data") {
      if (options.whatsappApi) return options.whatsappApi(route);
      const payload = { ...whatsappFixtures[options.whatsapp === "left" ? "left" : "default"], businessLogo: null };
      return route.fulfill({ headers: cors, json: { status: 200, success: true, message: "success", payload } });
    }
    if (url.hostname === "fonts.googleapis.com") return route.fulfill({ contentType: "text/css", body: "" });
    if (url.hostname === "cdn.example.com") {
      return route.fulfill({
        contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#0ea5e9"/><text x="40" y="54" font-size="42" text-anchor="middle" fill="#fff" font-family="sans-serif">A</text></svg>`,
      });
    }
    return network.answer(route);
  });

  await page.goto(SITE);
  return visited;
};

export const html = (head: string, body: string) =>
  `<!DOCTYPE html><html lang="en"><head><title>Shop</title>${head}</head><body>${body}</body></html>`;

/** Opens a page of your own on the shop's site, with the CDN and API answers of `visit`. */
export const openDocument = async (page: Page, document: string) => {
  const visited = await visit(page, { embeds: 0 });
  visited.requests.length = 0;
  await page.route(`${SITE}case`, (route) => route.fulfill({ contentType: "text/html", body: document }));
  await page.goto(`${SITE}case`);
  return visited;
};

/** Finds parts of the chat by role, as a person or a screen reader would. */
export const chat = (page: Page | FrameLocator) => {
  const host = page.locator("es-webchat");
  return {
    host,
    launcher: host.getByRole("button", { name: /^Ask us, chat with /, includeHidden: false }),
    dialog: host.getByRole("dialog"),
    field: host.getByRole("textbox", { name: "Message" }),
    send: host.getByRole("button", { name: "Send message" }),
    menuButton: host.getByRole("button", { name: "Chat menu" }),
    menu: host.getByRole("menu"),
    close: host.getByRole("button", { name: "Close chat" }),
    starters: host.getByRole("group", { name: "Suggested messages" }).getByRole("button"),
    unavailable: host.locator(".unavailable"),
    notice: host.getByRole("status"),
    message: host.locator(".message"),
    received: host.locator(".message.business .bubble"),
    sent: host.locator(".message.visitor"),
    badge: host.locator(".badge"),
    strip: host.locator(".strip"),
    jump: host.getByRole("button", { name: /new messages?$/ }),
    /** Everything the chat has said by itself, for a screen reader, with nothing in front of it. */
    announcer: host.locator(".panel > [aria-live=polite]"),
  };
};

export type Chat = ReturnType<typeof chat>;

/** What axe finds, and what it could not decide: a text whose contrast it cannot work out counts as unreadable. */
export const findings = async (page: Page) => {
  const { violations, incomplete } = await new AxeBuilder({ page }).include("es-webchat").analyze();
  // Whether a video in a message has captions depends on who sent it. The chat gets none to show, so axe can only ask
  const isSentVideo = ({ target }: (typeof incomplete)[number]["nodes"][number]) =>
    page.evaluate((path) => {
      const [outer, inner] = [path].flat(2);
      const root = document.querySelector(outer!)?.shadowRoot;
      return Boolean(inner && root?.querySelector(inner)?.matches(".message video"));
    }, target as string[]);
  const isForPeople = async (id: string, node: (typeof incomplete)[number]["nodes"][number]) =>
    id === "video-caption" && (await isSentVideo(node));
  const undecided = [];
  for (const { id, nodes } of incomplete) {
    const open = [];
    for (const node of nodes) if (!(await isForPeople(id, node))) open.push(node);
    undecided.push({ id, nodes: open });
  }
  return [...violations, ...undecided]
    .filter(({ nodes }) => nodes.length > 0)
    .map(({ id, nodes }) => [id, nodes.map((node) => node.html)] as const);
};

/** Opens the chat on a page that `visit` opened, and has "Hello" sent and accepted. */
export const startChat = async (page: Page, { api }: Network) => {
  const parts = chat(page);
  await parts.launcher.click();
  await parts.field.fill("Hello");
  await parts.send.click();
  await expect(parts.sent).toContainText("Sent");
  // Live, and complete, from here on: the events are asked for after the history
  await expect.poll(() => api.lead.sockets.size).toBe(1);
  await expect.poll(() => api.count("GET /events")).toBeGreaterThan(0);
  return parts;
};

/** Has the Visitor read everything. With unread messages the chat opens at the first of them, and may load older ones. */
export const readAll = async ({ jump }: Chat, { api }: Network) =>
  expect(async () => {
    for (let step = 0; step < 100 && (await jump.isVisible()); step++) await jump.click();
    expect(api.lead.receipts.visitor.read).toBe(api.lead.messages.at(-1)!.id);
  }).toPass();

/** Waits until `part` is at rest at exactly this place: the chat slides in when it opens. */
export const expectBox = (part: Locator, box: { x: number; y: number; width: number; height: number }) =>
  expect
    .poll(async () => {
      const now = await part.boundingBox();
      return (
        now && Object.fromEntries(Object.entries(now).map(([name, value]) => [name, Math.round(value * 100) / 100]))
      );
    })
    .toEqual(box);

/** Name of the focused element inside the chat, or null when focus is on the page. */
export const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.querySelector("es-webchat")?.shadowRoot?.activeElement;
    if (!element) return null;
    return element.getAttribute("aria-label") ?? element.textContent ?? element.tagName;
  });

/**
 * Page styles that try hard to hide or restyle everything. Not here: `filter` and `transform` on `<body>`, which move
 * everything fixed inside it (ADR 0002).
 */
export const HOSTILE_CSS = `
  *, *::before, *::after { all: revert; box-sizing: content-box !important; font: italic 31px/3 fantasy !important;
    color: lime !important; letter-spacing: 6px !important; word-spacing: 9px !important; text-transform: uppercase !important; border-radius: 0 !important;
    transition: all 3s !important; animation: none !important; direction: rtl !important; }
  html { font-size: 5px !important; }
  body { overflow-x: hidden; }
  html > :not(head, body), body > :not(header, main) { display: none !important; visibility: hidden !important; opacity: 0 !important;
    position: static !important; z-index: -1 !important; width: 1px !important; transform: scale(0) !important; pointer-events: none !important; }
  button, a, textarea, svg, img, h2, p, div { display: none !important; max-width: 3px !important; margin: 50px !important; }
  main, main p, header { display: block !important; }
`;

/** Type before the first availability answer arrives. */
export const draftBeforeClosing = async (page: Page, text: string) => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/webchat/availability", async (route) => {
    await wait;
    await route.fallback();
  });
  const parts = chat(page);
  await parts.launcher.click();
  await parts.field.fill(text);
  release();
  await expect(parts.unavailable).toBeVisible();
  await expect(parts.field).toBeHidden();
  await expect(parts.host.locator(".composer textarea")).toHaveValue(text);
  await expect(parts.unavailable.getByRole("button")).toBeFocused();
};
