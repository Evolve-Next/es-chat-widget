/**
 * The conversation engine with the real browser behind it: storage, locks and storage events between two tabs, and the
 * page's address. The API is the one in memory. No socket gets through, so the chat asks for events over HTTP.
 */
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Rolldown } from "vite";
import { build } from "vite";

import { FakeApi } from "../webchat/fake-api.ts";

const SITE = "https://example.com";
const page = fileURLToPath(new URL("conversation.page.ts", import.meta.url));

let script: string;
test.beforeAll(async () => {
  const result = await build({
    configFile: false,
    logLevel: "error",
    publicDir: false,
    build: { write: false, lib: { entry: page, formats: ["es"], fileName: "chat" } },
  });
  script = ([result].flat() as Rolldown.RolldownOutput[])[0]!.output[0].code;
});

const serve = async (context: BrowserContext) => {
  const api = new FakeApi({ now: Date.now });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === `${SITE}/chat.js`) return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.origin === SITE) {
      const body = '<!doctype html><title>Acme Store</title><script type="module" src="/chat.js"></script>';
      return route.fulfill({ contentType: "text/html", body });
    }
    if (!url.pathname.startsWith("/api/v1/webchat/")) return route.abort();
    const cors = {
      "access-control-allow-origin": SITE,
      "access-control-allow-headers": "Authorization, X-Widget-Key, Content-Type",
      "access-control-allow-methods": "GET, POST, DELETE",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const all = await request.allHeaders();
    const names = ["authorization", "x-widget-key", "content-type"].filter((name) => all[name]);
    const { status, body } = api.handle({
      method: request.method(),
      path: url.pathname + url.search,
      headers: Object.fromEntries(names.map((name) => [name, all[name]!])),
      origin: SITE,
      ...(request.postData() ? { body: request.postDataJSON() as unknown } : {}),
    });
    return route.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(body) });
  });
  return api;
};

const texts = (tab: Page) =>
  tab.evaluate(() =>
    window.chat
      .getState()
      .items.map(({ content, status }) => `${content.type === "text" ? content.text : content.type} ${status}`)
      .sort(),
  );

test("two tabs that start at the same moment share one conversation, and its end", async ({ context }) => {
  const api = await serve(context);
  const errors: string[] = [];
  const tabs = [await context.newPage(), await context.newPage()];
  for (const tab of tabs) {
    tab.on("pageerror", (error) => errors.push(String(error)));
    await tab.goto(`${SITE}/shop?utm_source=ad&email=a@b.c#top`);
    await tab.waitForFunction(() => Boolean(window.chat));
    await tab.evaluate(() => window.chat.open());
  }
  await expect.poll(() => api.count("GET /availability")).toBe(2);
  expect(await tabs[0]!.evaluate(() => localStorage.length)).toBe(0);

  // The website changes pages without loading them
  for (const tab of tabs) await tab.evaluate(() => history.pushState(null, "", "/shop/cart?email=a@b.c"));
  await Promise.all(tabs.map((tab, index) => tab.evaluate((text) => window.chat.send(text), `from ${index}`)));
  for (const tab of tabs)
    await expect.poll(() => texts(tab), { timeout: 15_000 }).toEqual(["from 0 sent", "from 1 sent"]);
  expect(api.lead.messages).toHaveLength(2);
  const start = api.requests.find(({ path }) => path.endsWith("/conversations"))!.body as { context: object };
  expect(start.context).toMatchObject({
    page_url: `${SITE}/shop/cart`,
    landing_page_url: `${SITE}/shop`,
    page_title: "Acme Store",
    utm: { source: "ad" },
    device_type: "desktop",
  });

  api.say(api.lead, "Hi!");
  for (const tab of tabs) await expect.poll(() => texts(tab), { timeout: 15_000 }).toContain("Hi! null");
  expect(await tabs[1]!.evaluate(() => window.chat.getState().connection)).toBe("polling");

  await tabs[0]!.reload();
  await tabs[0]!.waitForFunction(() => Boolean(window.chat));
  await tabs[0]!.evaluate(() => window.chat.open());
  await expect.poll(() => texts(tabs[0]!)).toHaveLength(3);

  await tabs[0]!.evaluate(() => window.chat.reset());
  for (const tab of tabs) await expect.poll(() => texts(tab)).toEqual([]);
  await expect.poll(() => tabs[1]!.evaluate(() => localStorage.length)).toBe(0);
  expect(api.lead.over).toBe("CONVERSATION_REVOKED");
  expect(await tabs[0]!.evaluate(() => document.cookie)).toBe("");
  expect(errors).toEqual([]);
  expect(api.violations).toEqual([]);
});
