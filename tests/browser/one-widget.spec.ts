/** One widget on a page (ADR 0002): what can go wrong between Web chat and the WhatsApp widget. */
import type { Page, Route } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { fixtures as whatsappFixtures } from "../../src/dev/fixtures.ts";
import { answerSettings, wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import { storagePrefix } from "../../src/webchat/conversation/store.ts";
import { API, CDN, chat, embedCode, SITE, startChat, visit } from "./harness.ts";

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "X-Widget-Key" };
const reply = (answer: { status: number }) => (route: Route) =>
  route.fulfill({ status: answer.status, headers: cors, json: answer });

const hasHideRule = (page: Page) =>
  page.evaluate(() => {
    const sheets = [...(document.adoptedStyleSheets ?? []), ...document.styleSheets];
    return sheets.some((sheet) => {
      try {
        return [...sheet.cssRules].some(
          (rule) => rule.cssText.includes(".es-chat-iconButton") && rule.cssText.includes("none"),
        );
      } catch {
        return false;
      }
    });
  });

const visibleButtonCount = (page: Page) =>
  page.evaluate(() => {
    const isVisible = (el: Element | null) => {
      if (!el || !el.isConnected) return false;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const wa = [...document.querySelectorAll(".es-chat-container:not(.es-inline) .es-chat-iconButton")].filter(
      isVisible,
    ).length;
    const wc = [...document.querySelectorAll("es-webchat")]
      .map((host) => host.shadowRoot?.querySelector(".launcher") ?? null)
      .filter(isVisible).length;
    return { wa, wc };
  });

test.describe("never without a button", () => {
  test("the page is without a body for a moment while we wait for an open WhatsApp box", async ({ page }) => {
    let apiReached = () => {};
    const reached = new Promise<void>((resolve) => (apiReached = resolve));
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors, console: logs } = await visit(page, {
      whatsapp: "right",
      appStatus: () => 503,
      api: async (route) => {
        apiReached();
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    await reached;
    const theirs = page.locator(".es-chat-iconButton");
    const theirBox = page.locator(".es-chat-box");
    await expect(theirs).toBeVisible();
    await theirs.click();
    await expect(theirBox).toHaveClass(/es-show/);
    await page.locator("#search").focus();

    // Settings resolve: the wait sees .es-chat-box.es-show and sleeps 500 ms
    releaseSettings();
    await page.waitForTimeout(100);

    // Page removes <body> (so document.body === null when the 500 ms poll wakes up), then appends a new <body> 900 ms later
    await page.evaluate(() => {
      const oldBody = document.body;
      const wa = oldBody.querySelector(".es-chat-container")!;
      wa.querySelector(".es-chat-box")?.classList.remove("es-show");
      wa.querySelector(".es-chat-iconButton")?.classList.remove("es-clicked");
      oldBody.remove();
      setTimeout(() => {
        const next = document.createElement("body");
        next.innerHTML = "<main>rebuilt</main>";
        next.append(wa);
        document.documentElement.append(next);
      }, 900);
    });

    await page.waitForTimeout(1300);
    const { launcher, host } = chat(page);
    await expect(launcher).toBeVisible();
    await launcher.click();
    await expect(host).toHaveCount(0);
    const counts = await visibleButtonCount(page);
    expect(errors).toEqual([]);
    expect(logs).not.toContain("[Web chat] Hidden: could not start on this page.");
    expect(counts).toEqual({ wa: 1, wc: 0 });
    await expect(host).toHaveCount(0);
  });

  test("the page is without a body for a moment when the settings come", async ({ page }) => {
    let apiReached = () => {};
    const reached = new Promise<void>((resolve) => (apiReached = resolve));
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors, console: logs } = await visit(page, {
      whatsapp: "right",
      appStatus: () => 503,
      api: async (route) => {
        apiReached();
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    await reached;
    await expect(page.locator(".es-chat-iconButton")).toBeVisible();

    // Remove body while settings are in flight, resolve settings while body is null, restore body 400 ms later
    const bodyIsNull = await page.evaluate(() => {
      const saved = document.body;
      Object.assign(window, { __savedBody: saved });
      saved.remove();
      return document.body === null;
    });
    expect(bodyIsNull).toBe(true);
    releaseSettings();
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      document.documentElement.append((window as unknown as { __savedBody: HTMLElement }).__savedBody);
    });
    await page.waitForTimeout(300);

    const { launcher, host } = chat(page);
    await expect(launcher).toBeVisible();
    await launcher.click();
    await expect(host).toHaveCount(0);
    const counts = await visibleButtonCount(page);
    expect(errors).toEqual([]);
    expect(logs).not.toContain("[Web chat] Hidden: could not start on this page.");
    expect(counts).toEqual({ wa: 1, wc: 0 });
    await expect(host).toHaveCount(0);
  });

  test("the page swaps its body during the settings load", async ({ page }) => {
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    await expect(page.locator(".es-chat-iconButton")).toBeVisible();
    await page.evaluate(() => {
      const wa = document.querySelector(".es-chat-container")!;
      const next = document.createElement("body");
      next.innerHTML = "<main>swapped during settings</main>";
      next.append(wa);
      document.body.replaceWith(next);
    });
    releaseSettings();
    await expect(chat(page).launcher).toBeVisible();
    await expect(page.locator(".es-chat-iconButton")).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("app.js never answers a click: WhatsApp is back", async ({ page }) => {
    await page.clock.install();
    await visit(page, {
      whatsapp: "right",
      app: () => new Promise(() => {}), // hangs forever
    });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();
    await expect(theirs).toBeHidden();

    await launcher.click();
    await expect(launcher).toHaveClass(/loading/);
    await page.clock.runFor(12_000);
    await expect(launcher).toHaveClass(/loading/);
    await page.clock.runFor(9_000);
    await expect(theirs).toBeVisible();
    await expect(host).toHaveCount(0);
  });

  test("app.js never answers the background load, then a click: WhatsApp is back", async ({ page }) => {
    await page.clock.install();
    await page.addInitScript((name) => localStorage.setItem(name, "{}"), `${storagePrefix(API)}id:wc_test`);
    await visit(page, {
      whatsapp: "right",
      app: () => new Promise(() => {}), // hangs forever
    });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();

    await launcher.click();
    await expect(launcher).toHaveClass(/loading/);
    await page.clock.runFor(12_000);
    await expect(launcher).toHaveClass(/loading/);
    await page.clock.runFor(9_000);
    await expect(theirs).toBeVisible();
    await expect(host).toHaveCount(0);
  });

  test("offline at the click: WhatsApp is back and opens", async ({ page, context }) => {
    let offline = false;
    const { errors } = await visit(page, {
      whatsapp: "right",
      app: async (route) => {
        if (offline) return route.abort("internetdisconnected");
        return route.fallback();
      },
    });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();
    await expect(theirs).toBeHidden();

    offline = true;
    await context.setOffline(true);
    await launcher.click();

    await expect(host).toHaveCount(0, { timeout: 5000 });
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirs).toBeVisible();
    await expect(theirs).toBeFocused();
    await theirs.click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    await context.setOffline(false);
    expect(errors).toEqual([]);
  });

  test("WhatsApp comes only after app.js failed at a click: it takes over", async ({ page }) => {
    let releaseWhatsapp = () => {};
    const waGate = new Promise<void>((resolve) => (releaseWhatsapp = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappFirst: false,
      appStatus: () => 503,
      whatsappApi: async (route) => {
        await waGate;
        const payload = { ...whatsappFixtures.default, businessLogo: null };
        await route.fulfill({ headers: cors, json: { status: 200, success: true, message: "success", payload } });
      },
    });
    const { launcher, notice, host } = chat(page);
    await expect(launcher).toBeVisible();

    // Visitor clicks Web chat before WhatsApp has mounted -> app.js fails -> error notice shown
    await launcher.click();
    await expect(notice).toHaveText("The chat could not be opened. Please try again.");

    // Now WhatsApp arrives on the page
    releaseWhatsapp();
    await expect(page.locator(".es-chat-container")).toHaveCount(1);
    await page.waitForTimeout(300);

    // Expect: WhatsApp should take over rather than being hidden behind a failed Web chat
    await expect(page.locator(".es-chat-iconButton")).toBeVisible();
    await expect(host).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("WhatsApp comes only after the background load failed: it takes over", async ({ page }) => {
    await page.addInitScript((name) => localStorage.setItem(name, "{}"), `${storagePrefix(API)}id:wc_test`);
    let releaseWhatsapp = () => {};
    const waGate = new Promise<void>((resolve) => (releaseWhatsapp = resolve));
    let appCalls = 0;
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappFirst: false,
      app: async (route) => {
        appCalls++;
        await route.fulfill({ status: 503, headers: cors, body: "" });
      },
      whatsappApi: async (route) => {
        await waGate;
        const payload = { ...whatsappFixtures.default, businessLogo: null };
        await route.fulfill({ headers: cors, json: { status: 200, success: true, message: "success", payload } });
      },
    });
    await expect(chat(page).launcher).toBeVisible();
    await expect.poll(() => appCalls).toBe(1);
    await page.waitForTimeout(200);

    // Now WhatsApp mounts after background load already failed
    releaseWhatsapp();
    await expect(page.locator(".es-chat-container")).toHaveCount(1);
    await page.waitForTimeout(300);

    await expect(page.locator(".es-chat-iconButton")).toBeVisible();
    await expect(chat(page).host).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("an app.js without mountV1: WhatsApp is back", async ({ page }) => {
    const { errors } = await visit(page, {
      whatsapp: "right",
      app: (route) =>
        route.fulfill({
          headers: cors,
          contentType: "text/javascript",
          body: "export const wrongExport = 1;",
        }),
    });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();
    await launcher.click();
    await expect(host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirs).toBeVisible();
    await expect(theirs).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("a WhatsApp widget that the page hides does not take over", async ({ page }) => {
    const { errors } = await visit(page, {
      appStatus: () => 503,
      html: {
        body: `<main>Shop</main><div style="display:none"><div class="es-chat-container es-right"><button class="es-chat-iconButton" type="button">WA</button></div></div>`,
      },
    });
    const { launcher } = chat(page);
    await expect(launcher).toBeVisible();
    await launcher.click();
    await page.waitForTimeout(300);

    // Visitor must not be left with zero visible buttons
    const counts = await visibleButtonCount(page);
    expect(counts.wc + counts.wa).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test("a page that redraws its body without a pause: WhatsApp is back", async ({ page }) => {
    const { errors } = await visit(page, { whatsapp: "right" });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();
    await expect(theirs).toBeHidden();

    // 30 rapid redraws without pausing -> exceeds REDRAW_LIMIT (1000 / 40 = 25)
    await page.evaluate(async () => {
      const wa = document.querySelector(".es-chat-container")!;
      for (let i = 0; i < 30; i++) {
        const next = document.createElement("body");
        next.innerHTML = `<main>redraw ${i}</main>`;
        next.append(wa);
        document.body.replaceWith(next);
        await Promise.resolve();
      }
    });

    await expect(host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirs).toBeVisible();
    await theirs.click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });

  test("the API says no during the background load: WhatsApp is back", async ({ page }) => {
    const { errors, network } = await visit(page, { whatsapp: "right" });
    await startChat(page, network);
    // Reload as returning visitor with business disabled on the Visitor API (settings still say enabled)
    network.api.business.enabled = false;
    await page.reload();

    const theirs = page.locator(".es-chat-iconButton");
    await expect(chat(page).host).toHaveCount(0, { timeout: 5000 });
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirs).toBeVisible();
    await theirs.click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });

  test("settings that say disabled: WhatsApp stays, without a rule of ours", async ({ page }) => {
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappNudge: true,
      settings: { ...wireFixtures.default, enabled: false },
    });
    await page.waitForTimeout(300);
    await expect(chat(page).host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(page.locator(".es-chat-iconButton")).toBeVisible();
    await expect(page.locator(".es-notification-bubble")).toBeVisible();
    await page.locator(".es-chat-iconButton").click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });

  test("the chat fails while it opens: a button stays", async ({ page }) => {
    await visit(page, {
      whatsapp: "right",
      app: (route) =>
        route.fulfill({
          headers: cors,
          contentType: "text/javascript",
          body: 'export const mountV1 = () => ({ open() { throw new Error("open failed"); }, hide() {}, handleKey() {} });',
        }),
    });
    const { launcher } = chat(page);
    await expect(launcher).toBeVisible();
    await launcher.click();
    await page.waitForTimeout(300);

    const counts = await visibleButtonCount(page);
    expect(counts.wc + counts.wa).toBeGreaterThan(0);
  });
});

test.describe("never over an open WhatsApp box", () => {
  test("a click on the WhatsApp button just before ours comes", async ({ page }) => {
    let apiReached = () => {};
    const reached = new Promise<void>((resolve) => (apiReached = resolve));
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    await page.exposeFunction("__releaseSettingsNow", () => releaseSettings());
    const { errors } = await visit(page, {
      whatsapp: "right",
      api: async (route) => {
        apiReached();
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    await reached;
    const theirs = page.locator(".es-chat-iconButton");
    const theirBox = page.locator(".es-chat-box");
    await expect(theirs).toBeVisible();

    // Release settings synchronously from the click event (t = 0 ms, well inside WhatsApp's 300 ms LAUNCH_DELAY_MS)
    await page.evaluate(() => {
      document.querySelector(".es-chat-iconButton")!.addEventListener("click", () => {
        (window as unknown as { __releaseSettingsNow: () => void }).__releaseSettingsNow();
      });
    });
    // Real pointer click (not .focus() + Enter)
    await theirs.click();
    await expect(theirBox).toHaveClass(/es-show/);
    await page.waitForTimeout(600);

    // Web chat must NOT have mounted over the open WhatsApp box
    await expect(chat(page).host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test("a click on the WhatsApp nudge just before ours comes", async ({ page }) => {
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappNudge: true,
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    const nudge = page.locator(".es-notification-bubble");
    const theirBox = page.locator(".es-chat-box");
    await expect(nudge).toHaveClass(/es-show/);
    await expect(nudge).toBeVisible();

    // Clicking the nudge triggers launcher.click() programmatically (no focus on .es-chat-iconButton)
    await nudge.click();
    releaseSettings();
    await expect(theirBox).toHaveClass(/es-show/);
    await page.waitForTimeout(600);

    // Web chat must NOT have mounted over the open WhatsApp box
    await expect(chat(page).host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test("the focus is on the WhatsApp button when ours comes: Enter opens our chat", async ({ page }) => {
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    const theirs = page.locator(".es-chat-iconButton");
    const theirBox = page.locator(".es-chat-box");
    await expect(theirs).toBeVisible();

    await theirs.focus();
    releaseSettings();
    await expect(chat(page).launcher).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(chat(page).dialog).toBeVisible();
    await page.waitForTimeout(600);
    await expect(theirBox).not.toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });

  test("the WhatsApp box is opened again right after it was closed", async ({ page }) => {
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    const theirs = page.locator(".es-chat-iconButton");
    const theirBox = page.locator(".es-chat-box");
    await expect(theirs).toBeVisible();
    await theirs.click();
    await expect(theirBox).toHaveClass(/es-show/);

    // Release settings so the wait enters its 500 ms while-loop
    releaseSettings();
    await page.waitForTimeout(350);

    // Dismiss WhatsApp box (gives focus back to theirs), then immediately press Enter before the 500 ms poll wakes up
    await page.locator(".es-chat-dismiss").click();
    await expect(theirBox).not.toHaveClass(/es-show/);
    await page.keyboard.press("Enter");

    await expect(theirBox).toHaveClass(/es-show/);
    await page.waitForTimeout(600);

    // Web chat must NOT mount over the re-opened WhatsApp box
    await expect(chat(page).host).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe("the rule and the styles of the page", () => {
  test("page CSS with !important for the WhatsApp classes", async ({ page }) => {
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappNudge: true,
      html: {
        css: `
          body .es-chat-container.es-right .es-chat-iconButton { display: inline-flex !important; }
          body .es-chat-container .es-notification-bubble.es-show { display: flex !important; }
        `,
      },
    });
    await expect(chat(page).launcher).toBeVisible();
    await expect(page.locator(".es-notification-bubble")).toHaveClass(/es-show/);
    await expect(page.locator(".es-chat-iconButton")).toBeHidden();
    await expect(page.locator(".es-notification-bubble")).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("page CSS with an ID and !important", async ({ page }) => {
    const { errors } = await visit(page, {
      whatsapp: "right",
      html: {
        attributes: 'id="shop-root"',
        css: `#shop-root .es-chat-iconButton { display: flex !important; }`,
      },
    });
    await expect(chat(page).launcher).toBeVisible();
    await expect(page.locator(".es-chat-iconButton")).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("a strict Content-Security-Policy reports nothing of ours", async ({ page }) => {
    await page.addInitScript(() => {
      const blocked: string[] = ((window as unknown as { __blocked: string[] }).__blocked = []);
      document.addEventListener("securitypolicyviolation", (event) =>
        blocked.push(`${event.effectiveDirective} ${event.blockedURI}`),
      );
    });
    const csp = `default-src 'none'; script-src ${CDN.easysocial}; style-src ${CDN.easysocial} https://fonts.googleapis.com; connect-src ${API}; img-src data:`;
    const { errors } = await visit(page, { embeds: 0, whatsapp: "right" });
    await page.route(`${SITE}strict`, (route) =>
      route.fulfill({
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": csp,
        },
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Strict CSP</title><link rel="icon" href="data:,"></head><body><main>Shop</main><script src="${CDN.easysocial}/es.chat.min.js?t=default" data-nudge="0" data-nudge-text="Hi"></script>${embedCode()}</body></html>`,
      }),
    );
    await page.goto(`${SITE}strict`);
    const { launcher, dialog } = chat(page);
    await expect(launcher).toBeVisible();
    await expect(page.locator(".es-chat-iconButton")).toBeHidden();
    await expect(page.locator(".es-notification-bubble")).toBeHidden();
    await launcher.click();
    await expect(dialog).toBeVisible();
    const blocked = await page.evaluate(() => (window as unknown as { __blocked: string[] }).__blocked);
    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("a browser without constructed sheets", async ({ page }) => {
    await page.addInitScript(() => {
      const Orig = window.CSSStyleSheet;
      // Simulate older Safari/browser where constructable stylesheets throw Illegal constructor
      window.CSSStyleSheet = new Proxy(Orig, {
        construct() {
          throw new TypeError("Illegal constructor");
        },
      });
    });
    const { errors } = await visit(page, { whatsapp: "right", whatsappNudge: true, appStatus: () => 503 });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();
    // Check light DOM directly (Playwright's CSS locator pierces shadowRoot, which also falls back to <style>)
    expect(await page.evaluate(() => document.querySelectorAll("es-webchat > style").length)).toBe(1);
    await expect(theirs).toBeHidden();
    await expect(page.locator(".es-notification-bubble")).toBeHidden();

    await launcher.click();
    await expect(host).toHaveCount(0);
    expect(await page.evaluate(() => document.querySelectorAll("es-webchat > style").length)).toBe(0);
    await expect(theirs).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a sheet that the page pushes later stays", async ({ page }) => {
    const { errors } = await visit(page, { whatsapp: "right", appStatus: () => 503 });
    const { launcher, host } = chat(page);
    await expect(launcher).toBeVisible();

    await page.evaluate(() => {
      const s = new CSSStyleSheet();
      s.replaceSync("main { outline: 3px solid rgb(1, 2, 3); }");
      document.adoptedStyleSheets.push(s);
      Object.assign(window, { __pushed: s });
    });
    await expect(page.locator("main")).toHaveCSS("outline-width", "3px");

    await launcher.click();
    await expect(host).toHaveCount(0);
    const kept = await page.evaluate(() =>
      document.adoptedStyleSheets.includes((window as unknown as { __pushed: CSSStyleSheet }).__pushed),
    );
    expect(kept).toBe(true);
    await expect(page.locator("main")).toHaveCSS("outline-width", "3px");
    expect(errors).toEqual([]);
  });
});

test.describe("focus", () => {
  test("in an iframe, the focus of the page around it stays", async ({ page }) => {
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      embeds: 0,
      whatsapp: "right",
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    await page.route(`${SITE}iframe-parent`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><body><input id="parent-input" type="text"><iframe id="child" src="${SITE}iframe-child" style="width:500px;height:500px"></iframe></body></html>`,
      }),
    );
    await page.route(`${SITE}iframe-child`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><body><main>Child</main><script src="${CDN.easysocial}/es.chat.min.js?t=default"></script>${embedCode()}</body></html>`,
      }),
    );
    await page.goto(`${SITE}iframe-parent`);

    const frame = page.frameLocator("#child");
    const waInFrame = frame.locator(".es-chat-iconButton");
    await expect(waInFrame).toBeVisible();

    // Visitor focuses WhatsApp button inside iframe, then moves focus to the parent page's input
    await waInFrame.focus();
    await page.locator("#parent-input").focus();
    await expect(page.locator("#parent-input")).toBeFocused();

    // Now Web chat finishes loading inside the iframe
    releaseSettings();
    await expect(chat(frame).launcher).toBeVisible({ timeout: 3000 });

    // Parent page input must keep focus (Web chat inside iframe must NOT steal it)
    await expect(page.locator("#parent-input")).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("the background load fails with the focus on our button: it goes on to the WhatsApp button", async ({
    page,
  }) => {
    await page.addInitScript((name) => localStorage.setItem(name, "{}"), `${storagePrefix(API)}id:wc_test`);
    let releaseApp = () => {};
    const appGate = new Promise<void>((resolve) => (releaseApp = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappFirst: true,
      app: async (route) => {
        await appGate;
        await route.fulfill({ status: 503, headers: cors, body: "" });
      },
    });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();

    // Keyboard user focuses Web chat's launcher while background load is in flight
    await launcher.focus();
    await expect(launcher).toBeFocused();

    // Background load fails and hands back to WhatsApp
    releaseApp();
    await expect(host).toHaveCount(0);
    await expect(theirs).toBeVisible();

    // Focus should transfer to the WhatsApp button rather than dropping to <body>
    await expect(theirs).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("the API says no while the Visitor types: the focus goes on to the WhatsApp button", async ({ page }) => {
    const { errors, network } = await visit(page, { whatsapp: "right" });
    const { field, send, host } = await startChat(page, network);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(theirs).toBeHidden();

    network.api.business.enabled = false;
    await field.fill("Still there?");
    await send.click();

    await expect(host).toHaveCount(0);
    await expect(theirs).toBeVisible();
    // Visitor's focus was inside the open Web chat dialog; it should land on WhatsApp rather than dropping to <body>
    await expect(theirs).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("the Visitor went on to the page while app.js failed: the focus stays there", async ({ page }) => {
    let releaseApp = () => {};
    const appGate = new Promise<void>((resolve) => (releaseApp = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      app: async (route) => {
        await appGate;
        await route.fulfill({ status: 503, headers: cors, body: "" });
      },
    });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();

    await launcher.click();
    await page.locator("#search").focus();
    await expect(page.locator("#search")).toBeFocused();

    releaseApp();
    await expect(host).toHaveCount(0);
    await expect(theirs).toBeVisible();
    await expect(page.locator("#search")).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("Tab skips the hidden WhatsApp widget", async ({ page }) => {
    const { errors } = await visit(page, { whatsapp: "right", whatsappNudge: true });
    const { launcher } = chat(page);
    await expect(launcher).toBeVisible();
    await expect(page.locator(".es-chat-iconButton")).toBeHidden();
    await expect(page.locator(".es-notification-bubble")).toBeHidden();

    // Tab from the last page button (#buy) should land on Web chat launcher, never on hidden WhatsApp elements
    await page.locator("#buy").focus();
    await page.keyboard.press("Tab");
    const active = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      cls: document.activeElement?.className,
    }));
    expect(active.cls).not.toContain("es-chat-iconButton");
    expect(active.cls).not.toContain("es-close");
    expect(errors).toEqual([]);
  });
});

test.describe("several WhatsApp widgets", () => {
  test("two WhatsApp widgets: both go, both come back", async ({ page }) => {
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappNudge: true,
      appStatus: () => 503,
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
      html: {
        body: `<main>Two widgets</main>
          <div class="es-chat-container es-left" id="wa-second">
            <div class="es-notification-bubble es-show" style="display:flex"><p>Second nudge</p></div>
            <div class="es-chat-box es-show"><button class="es-chat-dismiss" type="button">x</button></div>
            <button class="es-chat-iconButton" type="button">WA2</button>
          </div>`,
      },
    });
    const { launcher, host } = chat(page);
    const buttons = page.locator(".es-chat-container:not(.es-inline) .es-chat-iconButton");
    await expect(buttons).toHaveCount(2);

    // Second widget's box is open -> Web chat must wait
    releaseSettings();
    await page.waitForTimeout(800);
    await expect(host).toHaveCount(0);

    // Close second widget's box -> Web chat arrives and hides BOTH floating WhatsApp buttons & nudges
    await page.evaluate(() => document.querySelector("#wa-second .es-chat-box")!.classList.remove("es-show"));
    await expect(launcher).toBeVisible({ timeout: 3000 });
    await expect(buttons.nth(0)).toBeHidden();
    await expect(buttons.nth(1)).toBeHidden();
    await expect(page.locator("#wa-second .es-notification-bubble")).toBeHidden();

    // Hand back on app.js failure -> both return
    await launcher.click();
    await expect(host).toHaveCount(0);
    await expect(buttons.nth(0)).toBeVisible();
    await expect(buttons.nth(1)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("an inline widget before a floating one: the floating one takes over", async ({ page }) => {
    const { errors } = await visit(page, {
      whatsapp: "right",
      appStatus: () => 503,
      html: {
        head: `<link rel="stylesheet" href="${CDN.easysocial}/es.chat.min.css">`,
        body: `<main>
          <div id="inline-wrap" style="position:relative;width:360px;height:400px">
            <div class="es-chat-container es-left es-inline">
              <div class="es-notification-bubble es-show" style="display:flex"><p>Inline nudge</p></div>
              <div class="es-chat-box es-show"><div class="es-body"><p>Inline box</p></div></div>
              <button class="es-chat-iconButton" id="inline-wa-btn" type="button">Inline WA</button>
            </div>
          </div>
        </main>`,
      },
    });
    const { launcher, host } = chat(page);
    const inlineBtn = page.locator("#inline-wa-btn");
    const floatingBtn = page.locator(".es-chat-container:not(.es-inline) .es-chat-iconButton");

    await expect(launcher).toBeVisible();
    await expect(inlineBtn).toBeVisible();
    await expect(floatingBtn).toBeHidden();

    // On app.js click failure, Web chat hands back to the FLOATING button (not the inline one)
    await launcher.click();
    await expect(host).toHaveCount(0);
    await expect(inlineBtn).toBeVisible();
    await expect(floatingBtn).toBeVisible();
    await expect(floatingBtn).toBeFocused();
    expect(errors).toEqual([]);
  });
});
