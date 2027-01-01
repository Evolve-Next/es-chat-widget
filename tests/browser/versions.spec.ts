/**
 * Browsers cache `chat.js` and `app.js` for an hour each, so after a release one can meet the other's previous version.
 * Here each side meets the first release of the interface: only what `mountV1` had then.
 */
import { expect, test } from "@playwright/test";

import type { WebChatApp } from "../../src/webchat/app-interface.ts";
import { storagePrefix } from "../../src/webchat/conversation/store.ts";
import { API, CDN, chat, newNetwork, SITE, visit } from "./harness.ts";

/** An app of the first release: no conversation, and nothing that was added to the panel later. */
const FIRST_APP = `export const mountV1 = (frame) => {
  const names = Object.keys(frame);
  const panel = document.createElement("div");
  panel.setAttribute("role", "dialog");
  panel.textContent = "First app";
  panel.hidden = true;
  panel.style.cssText = "position:fixed;right:20px;bottom:20px;width:200px;height:200px";
  frame.container.append(panel);
  window.frameNames = names;
  return {
    open: () => (panel.hidden = false),
    hide: () => (panel.hidden = true),
    handleKey: (event) => event.key === "Escape" && frame.requestClose(),
  };
};`;

test("this loader with the first app, also for a Visitor who comes back", async ({ page }) => {
  await page.addInitScript((name) => localStorage.setItem(name, "{}"), `${storagePrefix(API)}id:wc_test`);
  const { errors } = await visit(page, { embeds: 0 });
  await page.route(/\/webchat\/v1\/app\.js/, (route) =>
    route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      contentType: "text/javascript",
      body: FIRST_APP,
    }),
  );
  await page.evaluate((src) => {
    const script = document.createElement("script");
    script.src = src;
    script.dataset.widgetKey = "wc_test";
    document.head.append(script);
  }, `${CDN.easysocial}/webchat/v1/chat.js`);
  const { launcher, dialog } = chat(page);
  await launcher.click();
  await expect(dialog).toHaveText("First app");
  await page.evaluate(() => document.body.replaceWith(document.createElement("body")));
  await expect(dialog).toBeVisible();
  await page.evaluate(() => {
    const panel = document.querySelector("es-webchat")!.shadowRoot!.querySelector<HTMLElement>("[role=dialog]")!;
    panel.tabIndex = -1;
    panel.focus();
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(launcher).toBeFocused();
  // What the first app knows about is still handed over
  const names = await page.evaluate(() => (window as unknown as { frameNames: string[] }).frameNames);
  expect(names).toEqual(expect.arrayContaining(["container", "addStyles", "settings", "requestClose"]));
  expect(errors).toEqual([]);
});

test("passes the button box to open as second argument, measured before hiding the button", async ({ page }) => {
  const { errors } = await visit(page, { embeds: 0 });
  const SPY_APP = `export const mountV1 = (frame) => {
    const panel = document.createElement("div");
    panel.setAttribute("role", "dialog");
    panel.textContent = "Spy app";
    panel.hidden = true;
    frame.container.append(panel);
    return {
      open(takeFocus, from) {
        panel.hidden = false;
        const button = frame.container.parentElement.querySelector(".launcher");
        window.openedWith = {
          takeFocus,
          buttonHidden: button.hidden,
          from: from && { x: from.x, y: from.y, width: from.width, height: from.height },
        };
      },
      hide: () => (panel.hidden = true),
      handleKey: (event) => event.key === "Escape" && frame.requestClose(),
    };
  };`;
  await page.route(/\/webchat\/v1\/app\.js/, (route) =>
    route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      contentType: "text/javascript",
      body: SPY_APP,
    }),
  );
  await page.evaluate((src) => {
    const script = document.createElement("script");
    script.src = src;
    script.dataset.widgetKey = "wc_test";
    document.head.append(script);
  }, `${CDN.easysocial}/webchat/v1/chat.js`);
  const { launcher, dialog } = chat(page);
  await expect(launcher).toBeVisible();
  const before = (await launcher.boundingBox())!;
  await launcher.click();
  await expect(dialog).toHaveText("Spy app");
  const openedWith = await page.evaluate(
    () =>
      (
        window as unknown as {
          openedWith: {
            takeFocus: boolean;
            buttonHidden: boolean;
            from: { x: number; y: number; width: number; height: number };
          };
        }
      ).openedWith,
  );
  expect(openedWith.takeFocus).toBe(true);
  expect(openedWith.buttonHidden).toBe(true);
  expect(openedWith.from.width).toBeCloseTo(before.width, 0);
  expect(openedWith.from.height).toBeCloseTo(before.height, 0);
  expect(openedWith.from.x).toBeCloseTo(before.x, 0);
  expect(openedWith.from.y).toBeCloseTo(before.y, 0);
  expect(errors).toEqual([]);
});

/** What the first loader handed over, and no more. */
const mountWithFirstLoader = async ([address]: string[]) => {
  const { mountV1 } = (await import(address!)) as WebChatApp;
  const host = document.body.appendChild(document.createElement("es-webchat"));
  const container = document.createElement("div");
  container.dataset.side = "right";
  const shadow = host.attachShadow({ mode: "open" });
  const launcher = document.createElement("button");
  launcher.className = "first-launcher";
  shadow.append(container, launcher);
  const answer = await fetch("https://api.easysocial.in/api/v1/webchat/settings", {
    headers: { "X-Widget-Key": "wc_test" },
  });
  const { payload } = (await answer.json()) as { payload: unknown };
  const state = { closed: 0 };
  const panel = mountV1({
    container,
    addStyles(css) {
      const sheet = new CSSStyleSheet();
      // Two rules of the first loader's own stylesheet that the app builds on
      sheet.replaceSync(`*{box-sizing:border-box}[hidden]{display:none!important}${css}`);
      shadow.adoptedStyleSheets = [sheet];
    },
    settings: payload,
    requestClose() {
      state.closed++;
      panel.hide();
      launcher.focus();
    },
  });
  panel.open(true);
  Object.assign(window, { state, panel });
};

test("the first loader with this app: chats, and closes when Web chat is switched off", async ({ page }) => {
  const network = newNetwork();
  const { api } = network;
  const { errors } = await visit(page, { network, embeds: 0 });
  // The tag of the first loader is on the page, and the app finds the widget key there
  await page.route(`${CDN.easysocial}/webchat/v1/chat.js`, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  await page.evaluate((src) => {
    const script = document.createElement("script");
    script.src = src;
    script.dataset.widgetKey = "wc_test";
    document.head.append(script);
  }, `${CDN.easysocial}/webchat/v1/chat.js`);
  expect(page.url()).toBe(SITE);
  await page.evaluate(mountWithFirstLoader, [`${CDN.easysocial}/webchat/v1/app.js`]);
  const { field, sent, received } = chat(page);
  await field.fill("Hello");
  await chat(page).send.click();
  await expect(sent).toContainText("Sent");
  const answer = api.say(api.lead, "Hi!");
  await expect(received).toHaveText("Hi!");
  // Nothing else is on its way that would hear of the switch before the next message
  await expect.poll(() => api.lead.receipts.visitor.read).toBe(answer.id);
  await expect.poll(() => api.lead.sockets.size).toBe(1);
  await expect.poll(() => api.count("GET /events")).toBeGreaterThan(0);
  api.business.enabled = false;
  await field.fill("Hello?");
  await chat(page).send.click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { state: { closed: number } }).state.closed))
    .toBeGreaterThan(0);
  await expect(chat(page).dialog).toBeHidden();
  expect(errors).toEqual([]);
  expect(api.violations).toEqual([]);
});

for (const [name, isMinimised] of [
  ["minimised", true],
  ["open", false],
] as const) {
  test(`the first loader with this app: switched off while ${name}, focus stays in the field of the page`, async ({
    page,
  }) => {
    const network = newNetwork();
    const { api } = network;
    await visit(page, { network, embeds: 0 });
    await page.route(`${CDN.easysocial}/webchat/v1/chat.js`, (route) =>
      route.fulfill({ contentType: "text/javascript", body: "" }),
    );
    await page.evaluate((src) => {
      const script = document.createElement("script");
      script.src = src;
      script.dataset.widgetKey = "wc_test";
      document.head.append(script);
    }, `${CDN.easysocial}/webchat/v1/chat.js`);
    await page.evaluate(mountWithFirstLoader, [`${CDN.easysocial}/webchat/v1/app.js`]);
    const { field, send, sent, dialog } = chat(page);
    await field.fill("Hello");
    await send.click();
    await expect(sent).toContainText("Sent");
    await expect.poll(() => api.lead.sockets.size).toBe(1);
    if (isMinimised) {
      await page.evaluate(() => (window as unknown as { panel: { hide(): void } }).panel.hide());
      await expect(dialog).toBeHidden();
      await expect.poll(() => api.lead.sockets.size).toBe(0);
    }
    const search = page.getByRole("searchbox", { name: "Search" });
    await search.focus();
    const count = api.requests.length;
    api.business.enabled = false;
    if (isMinimised) {
      // It asks for the unread count when somebody looks at the page, at most every five seconds
      await expect
        .poll(
          async () => {
            await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
            return api.requests.slice(count).some(({ status }) => status === 403);
          },
          { timeout: 15_000 },
        )
        .toBe(true);
    } else {
      // The next connection is refused
      network.breakSockets();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { state: { closed: number } }).state.closed))
        .toBe(1);
    }
    await page.waitForTimeout(300);
    await expect(dialog).toBeHidden();
    await expect(search).toBeFocused();
  });
}
