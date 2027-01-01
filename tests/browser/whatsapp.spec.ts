import type { Page, Route } from "@playwright/test";
import { expect, test } from "@playwright/test";

import apiErrors from "../../contract/webchat/v1/fixtures/visitor/errors.json" with { type: "json" };
import { fixtures as whatsappFixtures } from "../../src/dev/fixtures.ts";
import { answerSettings, wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import type { WireSettings } from "../../src/webchat/contract/index.ts";
import { storagePrefix } from "../../src/webchat/conversation/store.ts";
import { API, CDN, chat, startChat, visit } from "./harness.ts";

const SETTINGS = `${API}/api/v1/webchat/settings`;
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "X-Widget-Key" };
const reply = (answer: { status: number }) => (route: Route) =>
  route.fulfill({ status: answer.status, headers: cors, json: answer });

const settingsOnSide = (side: "left" | "right", extra: Partial<WireSettings> = {}): WireSettings => ({
  ...wireFixtures.default,
  ...extra,
  appearance: { ...wireFixtures.default.appearance, position: side },
});

const hasHideRule = (page: Page) =>
  page.evaluate(() => {
    const sheets = [...document.adoptedStyleSheets, ...document.styleSheets];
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

const installFrameSampler = (page: Page) =>
  page.addInitScript(() => {
    const samples: { wa: boolean; wc: boolean }[] = [];
    Object.assign(window, { __buttonSamples: samples });
    const isVisible = (element: Element | null) => {
      if (!element || !element.isConnected) return false;
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    let started = false;
    const tick = () => {
      const wa = isVisible(document.querySelector(".es-chat-container:not(.es-inline) .es-chat-iconButton"));
      const wc = isVisible(document.querySelector("es-webchat")?.shadowRoot?.querySelector(".launcher") ?? null);
      if (wa || wc) started = true;
      if (started) samples.push({ wa, wc });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

const getSamples = (page: Page) =>
  page.evaluate(() => (window as unknown as { __buttonSamples: { wa: boolean; wc: boolean }[] }).__buttonSamples);

for (const size of [
  { width: 1280, height: 800 },
  { width: 390, height: 780 },
  { width: 320, height: 568 },
]) {
  test.describe(`${size.width}×${size.height}`, () => {
    test.use({ viewport: size });

    for (const whatsapp of ["right", "left"] as const) {
      for (const webchat of ["right", "left"] as const) {
        for (const whatsappFirst of [true, false]) {
          test(`Web chat (${webchat}) replaces WhatsApp (${whatsapp}), script ${whatsappFirst ? "after" : "before"} it`, async ({
            page,
          }) => {
            const { errors } = await visit(page, {
              settings: settingsOnSide(webchat),
              whatsapp,
              whatsappFirst,
              whatsappNudge: true,
            });
            const { launcher, dialog, close } = chat(page);
            const theirs = page.locator(".es-chat-container:not(.es-inline) .es-chat-iconButton");
            const nudge = page.locator(".es-chat-container:not(.es-inline) .es-notification-bubble");

            await expect(page.locator(".es-chat-container:not(.es-inline)")).toHaveCount(1);
            await expect(launcher).toBeVisible();
            await expect(theirs).toBeHidden();
            await expect(nudge).toBeHidden();

            // Flush at the bottom corner, never raised above the hidden WhatsApp button
            const box = (await launcher.boundingBox())!;
            expect(box.y + box.height).toBeCloseTo(size.height, 0);
            if (webchat === "right") expect(box.x + box.width).toBeCloseTo(size.width, 0);
            else expect(box.x).toBeCloseTo(0, 0);

            await launcher.click();
            await expect(dialog).toBeVisible();
            await expect(theirs).toBeHidden();
            await close.click();
            await expect(launcher).toBeVisible();
            await expect(theirs).toBeHidden();
            await expect(nudge).toBeHidden();
            expect(errors).toEqual([]);
          });
        }
      }
    }
  });
}

test("hides a WhatsApp nudge that would come later, also when business is closed and WhatsApp link is off", async ({
  page,
}) => {
  const settings = settingsOnSide("right", { whatsapp: { enabled: false, url: null } });
  const { errors, network } = await visit(page, {
    settings,
    whatsapp: "right",
    whatsappNudge: 1,
    whatsappFirst: true,
  });
  network.api.business.isAvailable = false;
  const { launcher, unavailable, close } = chat(page);
  const theirs = page.locator(".es-chat-iconButton");
  const nudge = page.locator(".es-notification-bubble");

  await expect(launcher).toBeVisible();
  await expect(theirs).toBeHidden();
  // Wait for the WhatsApp widget's own 1 s nudge timer to fire and add es-show + inline display: flex
  await expect(nudge).toHaveClass(/es-show/, { timeout: 4000 });
  await expect(nudge).toBeHidden();
  await expect(theirs).toBeHidden();

  await launcher.click();
  await expect(unavailable).toBeVisible();
  await expect(theirs).toBeHidden();
  await close.click();
  await expect(theirs).toBeHidden();
  expect(errors).toEqual([]);
});

test("WhatsApp comes late (seconds after our button): stays hidden and our button does not move", async ({ page }) => {
  const { errors } = await visit(page);
  const { launcher } = chat(page);
  await expect(launcher).toBeVisible();
  const before = (await launcher.boundingBox())!;

  await page.waitForTimeout(1500);
  await page.evaluate((src) => {
    const script = document.createElement("script");
    script.src = src;
    script.dataset.nudge = "0";
    script.dataset.nudgeText = "Hey there! Need assistance?";
    document.body.append(script);
  }, `${CDN.easysocial}/es.chat.min.js?t=default`);

  await expect(page.locator(".es-chat-container")).toHaveCount(1);
  await expect(page.locator(".es-chat-iconButton")).toBeHidden();
  await expect(page.locator(".es-notification-bubble")).toBeHidden();
  expect(await launcher.boundingBox()).toEqual(before);
  expect(errors).toEqual([]);
});

test("body swaps, empties, old body restored and a new WhatsApp widget keep WhatsApp hidden", async ({ page }) => {
  const { errors } = await visit(page, { whatsapp: "right", whatsappNudge: true });
  const { launcher, host } = chat(page);
  const theirs = page.locator(".es-chat-iconButton");
  await expect(launcher).toBeVisible();
  await expect(page.locator(".es-chat-container")).toHaveCount(1);
  await expect(theirs).toBeHidden();

  // Swap body for a fresh one
  await page.evaluate(() => {
    const next = document.createElement("body");
    next.innerHTML = "<main>no widget</main>";
    Object.assign(window, { oldBody: document.body });
    document.body.replaceWith(next);
  });
  await expect(launcher).toBeVisible();
  await expect(host).toHaveCount(1);

  // Empty body
  await page.evaluate(() => {
    document.body.innerHTML = "";
  });
  await expect(launcher).toBeVisible();
  await expect(host).toHaveCount(1);

  // Restore old body (which brings back the original WhatsApp widget)
  await page.evaluate(() => document.body.replaceWith((window as unknown as { oldBody: Node }).oldBody));
  await expect(launcher).toBeVisible();
  await expect(page.locator(".es-chat-container")).toHaveCount(1);
  await expect(theirs).toBeHidden();
  await expect(page.locator(".es-notification-bubble")).toBeHidden();
  await expect(host).toHaveCount(1);

  // Replace body and append a brand new WhatsApp widget into it
  await page.evaluate(() => {
    const fresh = document.createElement("body");
    fresh.innerHTML = `<main>fresh</main><div class="es-chat-container es-left"><div class="es-notification-bubble es-show" style="display:flex"><p>Hi</p></div><button class="es-chat-iconButton" type="button">WA</button></div>`;
    document.body.replaceWith(fresh);
  });
  await expect(launcher).toBeVisible();
  await expect(page.locator(".es-chat-iconButton")).toBeHidden();
  await expect(page.locator(".es-notification-bubble")).toBeHidden();
  await expect(host).toHaveCount(1);
  expect(errors).toEqual([]);
});

test.describe("WhatsApp chat box already open when Web chat gets ready", () => {
  test("stays open and works; ours comes only after it is closed, then the WhatsApp button does not come back", async ({
    page,
  }) => {
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    const { launcher, host, dialog } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    const theirBox = page.locator(".es-chat-box");

    await expect(theirs).toBeVisible();
    await theirs.click();
    await expect(theirBox).toHaveClass(/es-show/);
    await expect(theirBox.locator(".es-start-button")).toBeVisible();

    releaseSettings();
    await page.waitForTimeout(1000);
    // Still waiting: no flash, nothing over the open box, no hide rule yet
    await expect(host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirBox).toHaveClass(/es-show/);
    await expect(theirBox.locator(".es-message")).toBeVisible();

    // Visitor closes the WhatsApp box: ours arrives, WhatsApp button stays hidden
    await page.locator(".es-chat-dismiss").click();
    await expect(theirBox).not.toHaveClass(/es-show/);
    await expect(launcher).toBeVisible({ timeout: 3000 });
    await expect(theirs).toBeHidden();
    // Wait past WhatsApp's 400 ms button transition to confirm it never comes back
    await page.waitForTimeout(600);
    await expect(theirs).toBeHidden();

    await launcher.click();
    await expect(dialog).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a tap on the WhatsApp button just before ours comes: its box still opens, and ours waits", async ({ page }) => {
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
    await expect(theirs).toBeVisible();
    // Safari gives a button no focus at a tap; with the keyboard it has it everywhere
    await theirs.focus();
    await page.keyboard.press("Enter");
    releaseSettings();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    await page.waitForTimeout(1000);
    await expect(chat(page).host).toHaveCount(0);
    await page.locator(".es-chat-dismiss").click();
    await expect(chat(page).launcher).toBeVisible({ timeout: 3000 });
    // The WhatsApp button had the focus again, and went
    await expect(chat(page).launcher).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("the page takes the open WhatsApp box away: ours comes", async ({ page }) => {
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    const theirBox = page.locator(".es-chat-box");

    await theirs.click();
    await expect(theirBox).toHaveClass(/es-show/);
    releaseSettings();
    await page.waitForTimeout(800);
    await expect(host).toHaveCount(0);

    await page.evaluate(() => document.querySelector(".es-chat-container")!.remove());
    await expect(launcher).toBeVisible({ timeout: 3000 });
    expect(errors).toEqual([]);
  });
});

test.describe("when Web chat does not run, WhatsApp works as today and no rule of ours is added", () => {
  for (const [label, answer] of [
    ["Web chat switched off (CHANNEL_DISABLED)", apiErrors.CHANNEL_DISABLED],
    ["website not approved (ORIGIN_NOT_ALLOWED)", apiErrors.ORIGIN_NOT_ALLOWED],
  ] as const) {
    test(label, async ({ page }) => {
      const { errors, console } = await visit(page, {
        whatsapp: "right",
        whatsappNudge: true,
        api: reply(answer),
      });
      await expect.poll(() => console.filter((line) => line.startsWith("[Web chat] Hidden"))).toHaveLength(1);
      await expect(chat(page).host).toHaveCount(0);
      expect(await hasHideRule(page)).toBe(false);
      await expect(page.locator(".es-notification-bubble")).toBeVisible();
      await expect(page.locator(".es-chat-iconButton")).toBeVisible();
      await page.locator(".es-chat-iconButton").click();
      await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
      expect(errors).toEqual([]);
    });
  }

  test("settings fail for good after retries", async ({ page }) => {
    await page.clock.install();
    const { requests, errors, console } = await visit(page, {
      whatsapp: "right",
      whatsappNudge: true,
      api: reply(apiErrors.SERVICE_UNAVAILABLE),
    });
    const calls = () => requests.filter((url) => url === SETTINGS).length;
    for (const [index, seconds] of [1, 2, 4, 8, 16].entries()) {
      await expect.poll(calls).toBe(index + 1);
      await page.waitForTimeout(50);
      await page.clock.runFor(seconds * 1250);
    }
    await expect.poll(calls).toBe(6);
    await expect.poll(() => console.filter((line) => line.startsWith("[Web chat] Hidden"))).toHaveLength(1);
    await expect(chat(page).host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(page.locator(".es-chat-iconButton")).toBeVisible();
    await page.locator(".es-chat-iconButton").click();
    await page.clock.runFor(400);
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });
});

test.describe("when app.js cannot be loaded or mounting fails", () => {
  test("fails at a click with WhatsApp on the page: Web chat goes away, WhatsApp returns, takes focus and opens", async ({
    page,
  }) => {
    const { errors } = await visit(page, { whatsapp: "right", appStatus: () => 503 });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");

    await expect(launcher).toBeVisible();
    await expect(theirs).toBeHidden();
    await launcher.click();

    await expect(host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirs).toBeVisible();
    await expect(theirs).toBeFocused();
    await theirs.click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });

  test("fails at a click without WhatsApp on the page: notice shows and next click tries again", async ({ page }) => {
    const { errors } = await visit(page, { appStatus: (call) => (call === 1 ? 503 : 200) });
    const { launcher, notice, dialog } = chat(page);

    await launcher.click();
    await expect(notice).toHaveText("The chat could not be opened. Please try again.");
    await launcher.click();
    await expect(dialog).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("fails in the background load with WhatsApp on the page: Web chat goes away without stealing focus, WhatsApp works", async ({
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

    await expect(page.locator(".es-chat-container")).toHaveCount(1);
    await expect(chat(page).launcher).toBeVisible();
    await page.locator("#search").focus();
    releaseApp();

    const theirs = page.locator(".es-chat-iconButton");
    await expect(chat(page).host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirs).toBeVisible();
    await expect(page.locator("#search")).toBeFocused();
    await theirs.click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });

  test("fails in the background load without WhatsApp on the page: launcher stays quiet and click tries again", async ({
    page,
  }) => {
    await page.addInitScript((name) => localStorage.setItem(name, "{}"), `${storagePrefix(API)}id:wc_test`);
    const { errors } = await visit(page, { appStatus: (call) => (call === 1 ? 503 : 200) });
    const { launcher, notice, dialog } = chat(page);

    await expect(launcher).toBeVisible();
    await page.waitForTimeout(300);
    await expect(notice).toHaveText("");
    await launcher.click();
    await expect(dialog).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("mounting fails on click with WhatsApp on the page: Web chat goes away, WhatsApp returns with focus", async ({
    page,
  }) => {
    const { errors } = await visit(page, {
      whatsapp: "right",
      app: (route) =>
        route.fulfill({
          headers: cors,
          contentType: "text/javascript",
          body: 'export const mountV1 = () => { throw new Error("mount failed"); };',
        }),
    });
    const { launcher, host } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");

    await expect(launcher).toBeVisible();
    await expect(theirs).toBeHidden();
    await launcher.click();

    await expect(host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirs).toBeVisible();
    await expect(theirs).toBeFocused();
    await theirs.click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });

  test("mounting fails in background load with WhatsApp on the page: Web chat goes away and WhatsApp works", async ({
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
        await route.fulfill({
          headers: cors,
          contentType: "text/javascript",
          body: 'export const mountV1 = () => { throw new Error("mount failed"); };',
        });
      },
    });

    await expect(page.locator(".es-chat-container")).toHaveCount(1);
    await expect(chat(page).launcher).toBeVisible();
    releaseApp();

    const theirs = page.locator(".es-chat-iconButton");
    await expect(chat(page).host).toHaveCount(0);
    expect(await hasHideRule(page)).toBe(false);
    await expect(theirs).toBeVisible();
    await theirs.click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });

  test("mounting fails without WhatsApp on the page: notice shows and launcher stays", async ({ page }) => {
    const { errors } = await visit(page, {
      app: (route) =>
        route.fulfill({
          headers: cors,
          contentType: "text/javascript",
          body: 'export const mountV1 = () => { throw new Error("mount failed"); };',
        }),
    });
    const { launcher, notice, host } = chat(page);

    await launcher.click();
    await expect(notice).toHaveText("The chat could not be opened. Please try again.");
    await expect(host).toHaveCount(1);
    await expect(launcher).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test("when the API says during the chat that Web chat is not for this page, WhatsApp is back", async ({ page }) => {
  const { errors, network } = await visit(page, { whatsapp: "right" });
  const { field, send, host } = await startChat(page, network);
  const theirs = page.locator(".es-chat-iconButton");
  await expect(theirs).toBeHidden();

  network.api.business.enabled = false;
  await field.fill("Are you there?");
  await send.click();

  await expect(host).toHaveCount(0);
  expect(await hasHideRule(page)).toBe(false);
  await expect(theirs).toBeVisible();
  await theirs.click();
  await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
  expect(errors).toEqual([]);
});

test("when the page keeps removing Web chat, WhatsApp is back", async ({ page }) => {
  const { errors } = await visit(page, { whatsapp: "right" });
  const { launcher, host } = chat(page);
  const theirs = page.locator(".es-chat-iconButton");
  await expect(launcher).toBeVisible();
  await expect(theirs).toBeHidden();

  // REMOVAL_LIMIT is 5, so the 6th removal makes Web chat give up
  for (let time = 0; time < 6; time++) {
    await page.evaluate(() => document.querySelector("es-webchat")?.remove());
    if (time < 5) await expect(host).toHaveCount(1);
  }

  await expect(host).toHaveCount(0);
  expect(await hasHideRule(page)).toBe(false);
  await expect(theirs).toBeVisible();
  await theirs.click();
  await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
  expect(errors).toEqual([]);
});

test("works under a strict Content-Security-Policy without inline <style>", async ({ page }) => {
  await page.addInitScript(() => {
    const blocked: string[] = ((window as unknown as { blocked: string[] }).blocked = []);
    document.addEventListener("securitypolicyviolation", (event) =>
      blocked.push(`${event.effectiveDirective} ${event.blockedURI}`),
    );
  });
  const csp = `default-src 'none'; script-src ${CDN.easysocial}; style-src ${CDN.easysocial} https://fonts.googleapis.com; connect-src ${API}; img-src data:`;
  const { errors } = await visit(page, { whatsapp: "right", whatsappNudge: true, csp });
  const { launcher, dialog } = chat(page);

  await expect(launcher).toBeVisible();
  await expect(page.locator(".es-chat-iconButton")).toBeHidden();
  await expect(page.locator(".es-notification-bubble")).toBeHidden();
  await expect(page.locator("es-webchat > style")).toHaveCount(0);

  await launcher.click();
  await expect(dialog).toBeVisible();
  const blocked = await page.evaluate(() => (window as unknown as { blocked: string[] }).blocked);
  // At most the customer page's own inline <style> in <head>; never anything from Web chat
  expect(blocked.length).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test("works in a browser without adoptedStyleSheets, using a <style> in our host light DOM", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, "adoptedStyleSheets", {
      get: () => undefined,
      configurable: true,
    });
  });
  const { errors } = await visit(page, { whatsapp: "right", whatsappNudge: true, appStatus: () => 503 });
  const { launcher, host } = chat(page);
  const theirs = page.locator(".es-chat-iconButton");

  await expect(launcher).toBeVisible();
  await expect(page.locator("es-webchat > style")).toHaveCount(1);
  await expect(theirs).toBeHidden();
  await expect(page.locator(".es-notification-bubble")).toBeHidden();

  // Body swap keeps the light-DOM <style> inside our host
  await page.evaluate(() => {
    const widget = document.querySelector(".es-chat-container")!;
    const next = document.createElement("body");
    next.innerHTML = "<main>swapped</main>";
    next.append(widget);
    document.body.replaceWith(next);
  });
  await expect(launcher).toBeVisible();
  await expect(page.locator("es-webchat > style")).toHaveCount(1);
  await expect(theirs).toBeHidden();

  // Hand-back removes the <style> and brings WhatsApp back
  await launcher.click();
  await expect(host).toHaveCount(0);
  await expect(theirs).toBeVisible();
  await theirs.click();
  await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
  expect(errors).toEqual([]);
});

test("existing and later sheets in document.adoptedStyleSheets stay untouched", async ({ page }) => {
  await page.addInitScript(() => {
    const early = new CSSStyleSheet();
    early.replaceSync("main { border-left: 7px solid rgb(12, 34, 56); }");
    document.adoptedStyleSheets = [early];
    Object.assign(window, { __earlySheet: early });
  });
  const { errors } = await visit(page, { whatsapp: "right", appStatus: () => 503 });
  const { launcher, host } = chat(page);
  const theirs = page.locator(".es-chat-iconButton");

  await expect(launcher).toBeVisible();
  await expect(theirs).toBeHidden();
  await expect(page.locator("main")).toHaveCSS("border-left-width", "7px");

  const withLate = await page.evaluate(() => {
    const late = new CSSStyleSheet();
    late.replaceSync("header { border-top: 5px solid rgb(65, 43, 21); }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, late];
    Object.assign(window, { __lateSheet: late });
    const w = window as unknown as { __earlySheet: CSSStyleSheet; __lateSheet: CSSStyleSheet };
    return {
      count: document.adoptedStyleSheets.length,
      hasEarly: document.adoptedStyleSheets.includes(w.__earlySheet),
      hasLate: document.adoptedStyleSheets.includes(w.__lateSheet),
    };
  });
  expect(withLate).toEqual({ count: 3, hasEarly: true, hasLate: true });

  // Trigger disposal via app.js failure: only our sheet leaves
  await launcher.click();
  await expect(host).toHaveCount(0);
  await expect(theirs).toBeVisible();
  const afterDispose = await page.evaluate(() => {
    const w = window as unknown as { __earlySheet: CSSStyleSheet; __lateSheet: CSSStyleSheet };
    return {
      count: document.adoptedStyleSheets.length,
      exact: document.adoptedStyleSheets[0] === w.__earlySheet && document.adoptedStyleSheets[1] === w.__lateSheet,
    };
  });
  expect(afterDispose).toEqual({ count: 2, exact: true });
  await expect(page.locator("main")).toHaveCSS("border-left-width", "7px");
  await expect(page.locator("header")).toHaveCSS("border-top-width", "5px");
  expect(errors).toEqual([]);
});

test("an inline WhatsApp widget (.es-inline) stays visible and does not act as a fallback", async ({ page }) => {
  const { errors } = await visit(page, {
    appStatus: () => 503,
    html: {
      head: `<link rel="stylesheet" href="${CDN.easysocial}/es.chat.min.css">`,
      body: `<main><div id="preview" style="position:relative;width:360px;height:400px">
        <div class="es-chat-container es-right es-inline">
          <div class="es-notification-bubble es-show" style="display:flex"><p>Preview nudge</p></div>
          <div class="es-chat-box es-show"><div class="es-body"><p>Preview</p></div></div>
          <button class="es-chat-iconButton" type="button">WA</button>
        </div>
      </div></main>`,
    },
  });
  const { launcher, notice, host } = chat(page);
  const inlineBtn = page.locator(".es-chat-container.es-inline .es-chat-iconButton");
  const inlineNudge = page.locator(".es-chat-container.es-inline .es-notification-bubble");

  // Open inline chat box does not hold Web chat back, and inline button + nudge stay visible
  await expect(launcher).toBeVisible();
  await expect(inlineBtn).toBeVisible();
  await expect(inlineNudge).toBeVisible();

  // Failing app.js shows the notice instead of removing Web chat for an inline widget
  await launcher.click();
  await expect(notice).toHaveText("The chat could not be opened. Please try again.");
  await expect(host).toHaveCount(1);
  await expect(inlineBtn).toBeVisible();
  expect(errors).toEqual([]);
});

test("layout shift stays negligible with a WhatsApp widget on the page", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium measures it");
  await visit(page, { whatsapp: "right", whatsappNudge: true, whatsappFirst: false });
  await expect(chat(page).launcher).toBeVisible();
  await page.waitForTimeout(1500);
  const shift = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        setTimeout(() => resolve(0), 500);
        new PerformanceObserver((list) =>
          resolve(list.getEntries().reduce((sum, entry) => sum + (entry as unknown as { value: number }).value, 0)),
        ).observe({ type: "layout-shift", buffered: true });
      }),
  );
  expect(shift).toBeLessThan(0.01);
});

test.describe("every frame shows exactly one button: never both, never neither", () => {
  test("WhatsApp appears first, then Web chat replaces it, then app.js fails and hands back", async ({ page }) => {
    await installFrameSampler(page);
    let releaseSettings = () => {};
    const gate = new Promise<void>((resolve) => (releaseSettings = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappFirst: true,
      appStatus: () => 503,
      api: async (route) => {
        await gate;
        await reply(answerSettings("default"))(route);
      },
    });
    const { launcher } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");

    await expect(theirs).toBeVisible();
    await page.waitForTimeout(200);
    releaseSettings();
    await expect(launcher).toBeVisible();
    await expect(theirs).toBeHidden();
    await page.waitForTimeout(200);

    // Hand back on app.js failure
    await launcher.click();
    await expect(theirs).toBeVisible();
    await page.waitForTimeout(200);

    const samples = await getSamples(page);
    expect(samples.length).toBeGreaterThan(5);
    expect(samples.some((s) => s.wa && !s.wc)).toBe(true);
    expect(samples.some((s) => s.wc && !s.wa)).toBe(true);
    expect(samples.filter((s) => s.wa && s.wc)).toEqual([]);
    expect(samples.filter((s) => !s.wa && !s.wc)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("Web chat appears first, then WhatsApp loads later", async ({ page }) => {
    await installFrameSampler(page);
    let releaseWhatsapp = () => {};
    const gate = new Promise<void>((resolve) => (releaseWhatsapp = resolve));
    const { errors } = await visit(page, {
      whatsapp: "right",
      whatsappFirst: false,
      whatsappApi: async (route) => {
        await gate;
        const payload = { ...whatsappFixtures.default, businessLogo: null };
        await route.fulfill({ headers: cors, json: { status: 200, success: true, message: "success", payload } });
      },
    });
    await expect(chat(page).launcher).toBeVisible();
    await page.waitForTimeout(150);
    releaseWhatsapp();
    await expect(page.locator(".es-chat-container")).toHaveCount(1);
    await page.waitForTimeout(250);

    const samples = await getSamples(page);
    expect(samples.length).toBeGreaterThan(5);
    expect(samples.every((s) => s.wc && !s.wa)).toBe(true);
    expect(errors).toEqual([]);
  });
});

test("WhatsApp alone on the page: nothing of ours is present", async ({ page }) => {
  const { requests, errors } = await visit(page, { embeds: 0, whatsapp: "right", whatsappNudge: true });
  const theirs = page.locator(".es-chat-iconButton");

  await expect(theirs).toBeVisible();
  await expect(page.locator(".es-notification-bubble")).toBeVisible();
  await expect(chat(page).host).toHaveCount(0);
  expect(await hasHideRule(page)).toBe(false);
  expect(await page.evaluate(() => "ESWebChat" in window)).toBe(false);
  expect(requests.filter((url) => url.includes("/webchat/"))).toEqual([]);

  await theirs.click();
  await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
  expect(errors).toEqual([]);
});
