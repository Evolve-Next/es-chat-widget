import type { Route } from "@playwright/test";
import { expect, test } from "@playwright/test";

import errors from "../../contract/webchat/v1/fixtures/visitor/errors.json" with { type: "json" };
import oldApi from "../../contract/webchat/v1/fixtures/visitor/old_api.json" with { type: "json" };
import { contrast } from "../../src/webchat/colour.ts";
import { answerSettings, wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import { storagePrefix } from "../../src/webchat/conversation/store.ts";
import { API, CDN, chat, earlyEmbed, embedCode, html, openDocument, SITE, startChat, visit } from "./harness.ts";

const SETTINGS = `${API}/api/v1/webchat/settings`;
const AVAILABILITY = `${API}/api/v1/webchat/availability`;
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "X-Widget-Key" };
const reply = (answer: { status: number }) => (route: Route) =>
  route.fulfill({ status: answer.status, headers: cors, json: answer });

for (const [name, cdn] of Object.entries(CDN)) {
  test(`loads from the ${name} host, and app.js only when the chat is opened`, async ({ page }) => {
    const { requests, errors } = await visit(page, { cdn });
    const { launcher, dialog } = chat(page);
    await expect(launcher).toBeVisible();
    expect(requests).toEqual([`${cdn}/webchat/v1/chat.js`, SETTINGS]);

    await launcher.click();
    await expect(dialog).toBeVisible();
    // Then the chat asks if the business takes messages (#2817, item 11)
    await expect.poll(() => requests.slice(3)).toEqual([AVAILABILITY]);
    expect(requests[2]).toMatch(new RegExp(`^${cdn}/webchat/v1/app\\.js\\?v=[0-9a-f]{10}$`));
    expect(errors).toEqual([]);
  });
}

test("sends the widget key as a header", async ({ page }) => {
  const seen = page.waitForRequest((request) => request.url() === SETTINGS && request.method() === "GET");
  await visit(page);
  expect(await (await seen).headerValue("x-widget-key")).toBe("wc_test");
});

test("two script tags give one chat", async ({ page }) => {
  const { requests } = await visit(page, { embeds: 2 });
  await expect(chat(page).launcher).toHaveCount(1);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("es-webchat")).toHaveCount(1);
  expect(requests.filter((url) => url === SETTINGS)).toHaveLength(1);
});

test.describe("nothing is kept before the first message", () => {
  test("opening, looking around, typing a draft and closing writes nothing and asks for nothing more", async ({
    page,
    context,
  }) => {
    // Any use of these at all is recorded, not only what is left behind. Of localStorage: anything but reading
    await page.addInitScript(() => {
      const touched: string[] = ((window as unknown as { touched: string[] }).touched = []);
      for (const name of ["sessionStorage", "indexedDB", "caches", "cookieStore"] as const) {
        const real = (window as unknown as Record<string, unknown>)[name];
        Object.defineProperty(window, name, { configurable: true, get: () => (touched.push(name), real) });
      }
      const storage = window.localStorage;
      const reads = ["getItem", "key", "length"];
      const watched = new Proxy(storage, {
        get(target, name) {
          if (!reads.includes(String(name)) && typeof name !== "symbol") touched.push(`localStorage.${name}`);
          const value = Reflect.get(target, name, target) as unknown;
          return typeof value === "function" ? (value.bind(target) as unknown) : value;
        },
        set: (_, name) => (touched.push(`localStorage.${String(name)} =`), true),
        defineProperty: (_, name) => (touched.push(`localStorage.${String(name)} =`), true),
        deleteProperty: (_, name) => (touched.push(`delete localStorage.${String(name)}`), true),
      });
      Object.defineProperty(window, "localStorage", { configurable: true, get: () => watched });
      const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")!;
      Object.defineProperty(document, "cookie", {
        get: () => (touched.push("cookie"), cookie.get!.call(document) as string),
        set: () => void touched.push("cookie write"),
      });
      for (const name of ["pushState", "replaceState"] as const) history[name] = () => void touched.push(name);
      navigator.sendBeacon = () => (touched.push("beacon"), true);
      const Socket = window.WebSocket;
      window.WebSocket = class extends Socket {
        constructor(...args: ConstructorParameters<typeof Socket>) {
          touched.push("WebSocket");
          super(...args);
        }
      };
    });
    const { requests, errors, network } = await visit(page);
    const { launcher, dialog, starters, menuButton, menu, field, close } = chat(page);
    await expect(launcher).toBeVisible();
    await page.waitForTimeout(300);
    // A page that nobody chats on: the settings and nothing else
    expect(requests).toEqual([`${CDN.easysocial}/webchat/v1/chat.js`, SETTINGS]);

    await launcher.click();
    await expect(starters).toHaveCount(4);
    await menuButton.click();
    await expect(menu).toBeVisible();
    await field.fill("a draft that is not sent");
    await field.press("End");
    await field.pressSequentially(" yet");
    await close.click();
    await expect(dialog).toBeHidden();
    await launcher.click();
    await expect(dialog).toBeVisible();
    await expect(field).toHaveValue("a draft that is not sent yet");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);

    const touched = () => page.evaluate(() => (window as unknown as { touched: string[] }).touched);
    expect(await touched()).toEqual([]);
    expect(await context.cookies()).toEqual([]);
    expect((await context.storageState({ indexedDB: true })).origins).toEqual([]);
    // Whether the business takes messages is asked on each opening (#2817, item 11), and says nothing about the Visitor
    expect(requests.map((url) => url.replace(/\?.*/, ""))).toEqual([
      `${CDN.easysocial}/webchat/v1/chat.js`,
      SETTINGS,
      `${CDN.easysocial}/webchat/v1/app.js`,
      AVAILABILITY,
      AVAILABILITY,
    ]);
    for (const { headers, body } of network.api.requests) {
      expect(Object.keys(headers)).toEqual(["x-widget-key"]);
      expect(body).toBeUndefined();
    }
    expect(errors).toEqual([]);

    // Control: the first message does write, so the check above would have noticed
    await launcher.click();
    await field.press("Enter");
    await expect(chat(page).sent).toContainText("Sent");
    expect(await touched()).toContain("localStorage.setItem");
    expect(network.api.violations).toEqual([]);
  });

  test("the business picture is the one other request, and waits until the chat is opened", async ({ page }) => {
    const { requests } = await visit(page, { settings: "decision_example" });
    await expect(chat(page).launcher).toBeVisible();
    expect(requests).toHaveLength(2);
    await chat(page).launcher.click();
    const others = () => requests.slice(3).filter((url) => url !== AVAILABILITY);
    await expect.poll(others).toEqual(["https://cdn.example.com/support.png"]);
    await expect.poll(() => requests.length).toBe(5);
  });
});

test("a Visitor who comes back: the business picture still waits for the opening", async ({ page }) => {
  const { network, requests } = await visit(page, { settings: "decision_example" });
  await startChat(page, network);
  requests.length = 0;
  await page.reload();
  await expect.poll(() => requests.some((url) => url.includes("/app.js"))).toBe(true);
  await page.waitForTimeout(700);
  expect(requests.filter((url) => url.includes("cdn.example.com"))).toEqual([]);
  // What one page costs: the loader, the settings, the app, and at most one look for unread messages
  const paths = requests.map((url) => new URL(url).pathname);
  expect(paths.filter((path) => !path.endsWith("/unread")).sort()).toEqual([
    "/api/v1/webchat/settings",
    "/webchat/v1/app.js",
    "/webchat/v1/chat.js",
  ]);
  expect(paths.length).toBeLessThanOrEqual(4);
  await chat(page).launcher.click();
  await expect.poll(() => requests.some((url) => url.includes("cdn.example.com"))).toBe(true);
});

test("after a finished reset the next page costs no more than for a stranger", async ({ page }) => {
  const { network, requests } = await visit(page);
  const { api } = network;
  const { menuButton, menu, host, launcher } = await startChat(page, network);
  await menuButton.click();
  await menu.getByRole("menuitem", { name: "Start new chat" }).click();
  await host.getByRole("button", { name: "Start new chat" }).click();
  await expect.poll(() => api.lead.over).toBe("CONVERSATION_REVOKED");
  await page.waitForTimeout(500);
  requests.length = 0;
  await page.reload();
  await expect(launcher).toBeVisible();
  await page.waitForTimeout(500);
  expect(requests).toHaveLength(2);
});

test("works where storage is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ["localStorage", "sessionStorage", "indexedDB"]) {
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      });
    }
  });
  const { errors } = await visit(page);
  await chat(page).launcher.click();
  await expect(chat(page).dialog).toBeVisible();
  expect(errors).toEqual([]);
});

test("works under a policy that allows only the CDN and the API", async ({ page }) => {
  await page.addInitScript(() => {
    const blocked: string[] = ((window as unknown as { blocked: string[] }).blocked = []);
    document.addEventListener("securitypolicyviolation", (event) =>
      blocked.push(`${event.effectiveDirective} ${event.blockedURI}`),
    );
  });
  const csp = `default-src 'none'; script-src ${CDN.easysocial}; connect-src ${API}; style-src 'self'; require-trusted-types-for 'script'`;
  const { errors } = await visit(page, { csp, settings: "decision_example" });
  const { launcher, dialog, host } = chat(page);
  await launcher.click();
  await expect(dialog).toBeVisible();
  // Styled, and the picture that the policy blocks is removed cleanly
  expect((await dialog.boundingBox())!.width).toBe(460);
  await expect(host.locator(".logo")).toHaveCount(0);
  expect(errors).toEqual([]);
  // The one style is the page's own: the policy is on, and it stops nothing that the chat needs
  const blocked = await page.evaluate(() => (window as unknown as { blocked: string[] }).blocked);
  expect(blocked.filter((entry) => !entry.startsWith("img-src ")).length).toBeLessThanOrEqual(1);
  expect(blocked).toContain("img-src https://cdn.example.com/support.png");
  expect(blocked.filter((entry) => /^(script|connect|style-src-attr)/.test(entry))).toEqual([]);
});

test.describe("when the API does not say yes", () => {
  const answers: Record<string, (route: Route) => Promise<unknown>> = {
    "an API without Web chat": reply(oldApi.route_not_deployed),
    ORIGIN_NOT_ALLOWED: reply(errors.ORIGIN_NOT_ALLOWED),
    CHANNEL_DISABLED: reply(errors.CHANNEL_DISABLED),
    WIDGET_UPDATE_REQUIRED: reply(errors.WIDGET_UPDATE_REQUIRED),
    garbage: (route) => route.fulfill({ headers: cors, contentType: "text/html", body: "<html>captive portal" }),
    "the wrong JSON": (route) => route.fulfill({ headers: cors, json: [1, 2, 3] }),
  };
  for (const [name, api] of Object.entries(answers)) {
    test(`${name}: hides at once and leaves the page alone`, async ({ page }) => {
      await page.clock.install();
      const { requests, errors, console } = await visit(page, { api });
      await expect.poll(() => console.filter((line) => line.startsWith("[Web chat] Hidden"))).toHaveLength(1);
      await page.clock.runFor(60_000);
      expect(requests.filter((url) => url === SETTINGS)).toHaveLength(1);
      await expect(page.locator("es-webchat")).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }

  for (const [name, api] of Object.entries({
    down: (route: Route) => route.abort("connectionrefused"),
    SERVICE_UNAVAILABLE: reply(errors.SERVICE_UNAVAILABLE),
  })) {
    test(`${name}: retries five times, then hides`, async ({ page }) => {
      await page.clock.install();
      const { requests, errors, console } = await visit(page, { api });
      const calls = () => requests.filter((url) => url === SETTINGS).length;
      for (const [index, seconds] of [1, 2, 4, 8, 16].entries()) {
        await expect.poll(calls).toBe(index + 1);
        await page.waitForTimeout(100);
        await page.clock.runFor(seconds * 1250);
      }
      await expect.poll(calls).toBe(6);
      await expect.poll(() => console.filter((line) => line.startsWith("[Web chat] Hidden"))).toHaveLength(1);
      await expect(page.locator("es-webchat")).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }

  test("down for a moment: appears once the API is back", async ({ page }) => {
    const { errors } = await visit(page, {
      api: (route, call) =>
        call < 2
          ? route.fulfill({ status: 502, headers: cors, body: "Bad gateway" })
          : reply(answerSettings("default"))(route),
    });
    await expect(chat(page).launcher).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("slow: the page is ready and usable long before the chat", async ({ page }) => {
    let answer = () => {};
    const { errors } = await visit(page, {
      api: async (route) => {
        await new Promise<void>((resolve) => (answer = resolve));
        await reply(answerSettings("default"))(route);
      },
    });
    // visit() has waited for the page's load event
    await page.getByRole("button", { name: "Add to cart" }).click();
    await expect(page.locator("es-webchat")).toHaveCount(0);
    answer();
    await expect(chat(page).launcher).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test("says so when app.js cannot be loaded, and works on the next try", async ({ page }) => {
  const { errors } = await visit(page, { appStatus: (call) => (call === 1 ? 503 : 200) });
  const { launcher, dialog, notice } = chat(page);
  await launcher.click();
  await expect(notice).toHaveText("The chat could not be opened. Please try again.");
  await expect(launcher).toBeEnabled();
  await launcher.click();
  await expect(dialog).toBeVisible();
  // The live region stays, with nothing in it and nothing to see
  await expect(notice).toHaveText("");
  await expect(notice).toHaveCSS("clip-path", "inset(50%)");
  expect(errors).toEqual([]);
});

test("a tag without a key does not stop the next one, which has it", async ({ page }) => {
  await visit(page, {
    html: { body: `<main>Shop</main><script src="${CDN.easysocial}/webchat/v1/chat.js"></script>` },
  });
  await expect(chat(page).launcher).toBeVisible({ timeout: 5000 });
});

test("a very long retry_after does not turn into no wait at all", async ({ page }) => {
  const { requests } = await visit(page, {
    api: (route) => route.fulfill({ status: 429, headers: cors, json: { payload: { retry_after: 3_000_000 } } }),
  });
  await page.waitForTimeout(2500);
  expect(requests.filter((url) => url === SETTINGS)).toHaveLength(1);
});

for (const policy of ["'nonce-abc'", "'nonce-abc' 'strict-dynamic'"]) {
  test(`works with script-src ${policy}`, async ({ page }) => {
    const { errors } = await visit(page, {
      embeds: 0,
      csp: `default-src 'none'; script-src ${policy}; connect-src ${API}`,
      html: { body: `<main>Shop</main>${embedCode().replace("<script", '<script nonce="abc"')}` },
    });
    await chat(page).launcher.click();
    await expect(chat(page).dialog).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test.describe("when the launcher shows", () => {
  test("settings that arrive during parsing: a slow deferred script does not hold the launcher back", async ({
    page,
    browserName,
  }) => {
    const holds: Record<string, () => void> = {};
    await visit(page, { embeds: 0 });
    await page.route("https://slow.example.net/*", async (route) => {
      await new Promise<void>((resolve) => (holds[new URL(route.request().url()).pathname] = resolve));
      await route.fulfill({ contentType: "text/javascript", body: "" });
    });
    const slow = (name: string, attribute = "") =>
      `<script src="https://slow.example.net/${name}" ${attribute}></script>`;
    await page.route(`${SITE}case`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: html(earlyEmbed(browserName) + slow("deferred", "defer"), `<main>Shop</main>${slow("parser")}<p>End</p>`),
      }),
    );
    const settings = page.waitForResponse((response) => response.url() === SETTINGS && response.status() === 200);
    await page.goto(`${SITE}case`, { waitUntil: "commit" });
    await settings;
    await page.waitForTimeout(300);
    holds["/parser"]!();
    // The body is complete from here on
    await expect.poll(() => page.evaluate(() => document.readyState)).toBe("interactive");
    await expect(page.getByText("End")).toBeVisible();
    await expect(chat(page).launcher).toBeVisible({ timeout: 3000 });
    holds["/deferred"]!();
  });

  for (const [name, tag] of Object.entries({
    async: embedCode(),
    defer: embedCode().replace(" async", " defer"),
    blocking: embedCode().replace(" async", ""),
  })) {
    test(`one working chat from <head>, ${name}, with a second valid tag beside it`, async ({ page }) => {
      const { requests, errors } = await openDocument(page, html(tag + embedCode(), `<main>Shop</main>${embedCode()}`));
      await chat(page).launcher.click();
      await expect(chat(page).dialog).toBeVisible();
      await expect(chat(page).host).toHaveCount(1);
      expect(requests.filter((url) => url === SETTINGS)).toHaveLength(1);
      expect(errors).toEqual([]);
    });
  }
});

test.describe("loader button", () => {
  const rgbToHex = (rgb: string) =>
    "#" +
    rgb
      .match(/^rgb\((\d+), (\d+), (\d+)\)$/)!
      .slice(1)
      .map((part) => Number(part).toString(16).padStart(2, "0"))
      .join("");

  for (const side of ["right", "left"] as const) {
    test(`tab on the ${side} sits flush with both edges with one round inner corner`, async ({ page }) => {
      const settings = {
        ...wireFixtures.default,
        appearance: { ...wireFixtures.default.appearance, position: side },
      };
      const { errors } = await visit(page, { settings });
      const { launcher } = chat(page);
      await expect(launcher).toBeVisible();
      await expect(launcher).toHaveAccessibleName("Ask us, chat with Acme Support");
      await expect(launcher.locator(".label")).toHaveText("Ask us");

      const box = (await launcher.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(48);
      expect(box.y + box.height).toBeCloseTo(800, 0);
      if (side === "right") expect(box.x + box.width).toBeCloseTo(1280, 0);
      else expect(box.x).toBeCloseTo(0, 0);

      const radius = await launcher.evaluate((element) => getComputedStyle(element).borderRadius);
      expect(radius).toBe(side === "right" ? "24px 0px 0px" : "0px 24px 0px 0px");
      expect(errors).toEqual([]);
    });
  }

  test("shortens after 160 px of scrolling and grows back, keeping Ask us in its accessible name", async ({ page }) => {
    await page.clock.install();
    const { network, errors } = await visit(page, { html: { css: "main{padding-bottom:3000px}" } });
    const { launcher, close, badge } = chat(page);
    await expect(launcher).toBeVisible();
    await expect(launcher).toHaveAccessibleName("Ask us, chat with Acme Support");
    const full = (await launcher.boundingBox())!;
    expect(full.width).toBeGreaterThan(100);

    // At 160 px it has not shortened yet
    await page.evaluate(() => scrollTo(0, 160));
    await expect(launcher).not.toHaveClass(/\bshort\b/);

    // Past 160 px it shortens to the mark
    await page.evaluate(() => scrollTo(0, 200));
    await expect(launcher).toHaveClass(/\bshort\b/);
    await expect.poll(async () => (await launcher.boundingBox())!.width).toBeLessThan(80);
    await expect(launcher).toHaveAccessibleName("Ask us, chat with Acme Support");

    // Scrolling back grows it back
    await page.evaluate(() => scrollTo(0, 0));
    await expect(launcher).not.toHaveClass(/\bshort\b/);
    await expect.poll(async () => Math.round((await launcher.boundingBox())!.width)).toBe(Math.round(full.width));
    await expect(launcher).toHaveAccessibleName("Ask us, chat with Acme Support");

    // Accessible name still contains "Ask us" with an unread count in both forms
    await startChat(page, network);
    await close.click();
    network.api.say(network.api.lead, "Hello from support");
    await page.clock.runFor(31_000);
    await expect(badge).toHaveText("1");
    await expect(launcher).toHaveAccessibleName("Ask us, chat with Acme Support, 1 unread message");
    await page.evaluate(() => scrollTo(0, 240));
    await expect(launcher).toHaveClass(/\bshort\b/);
    await expect(launcher).toHaveAccessibleName("Ask us, chat with Acme Support, 1 unread message");
    expect(errors).toEqual([]);
  });

  test("shows loading visibly inside the button while app.js is fetched", async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { errors } = await visit(page);
    await page.route(/\/webchat\/v1\/app\.js/, async (route) => {
      await gate;
      await route.fallback();
    });
    const { launcher, dialog, notice } = chat(page);
    await launcher.click();
    await expect(launcher).toHaveClass(/\bloading\b/);
    await expect(launcher.locator(".spinner")).toBeVisible();
    await expect(launcher.locator("svg")).toBeHidden();
    await expect(notice).toHaveText("Opening the chat");
    release();
    await expect(dialog).toBeVisible();
    expect(errors).toEqual([]);
  });

  for (const [kind, primaryColor] of [
    ["light", "#FDE047"],
    ["middle", "#16A34A"],
    ["dark", "#2563EB"],
  ] as const) {
    test(`colours for a ${kind} primary colour (${primaryColor}) reach at least 4.5 contrast`, async ({ page }) => {
      const settings = {
        ...wireFixtures.default,
        appearance: { ...wireFixtures.default.appearance, primary_color: primaryColor },
      };
      const { errors } = await visit(page, { settings });
      const { launcher } = chat(page);
      await expect(launcher).toBeVisible();
      const { bg, fg } = await launcher.evaluate((element) => {
        const style = getComputedStyle(element);
        return { bg: style.backgroundColor, fg: style.color };
      });
      const bgHex = rgbToHex(bg);
      const fgHex = rgbToHex(fg);
      expect(contrast(bgHex, fgHex)).toBeGreaterThanOrEqual(4.5);
      if (kind === "light") {
        expect(bgHex).toBe(primaryColor.toLowerCase());
        expect(fgHex).not.toBe("#ffffff");
        expect(fgHex).not.toBe("#000000");
      } else if (kind === "middle") {
        expect(bgHex).not.toBe(primaryColor.toLowerCase());
        expect(fgHex).toBe("#ffffff");
      } else {
        expect(bgHex).toBe(primaryColor.toLowerCase());
        expect(fgHex).toBe("#ffffff");
      }
      expect(errors).toEqual([]);
    });
  }

  test("reduced motion stops button and loading animations and transitions", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    await visit(page, { html: { css: "main{padding-bottom:3000px}" } });
    await page.route(/\/webchat\/v1\/app\.js/, async (route) => {
      await gate;
      await route.fallback();
    });
    const { launcher } = chat(page);
    await expect(launcher).toHaveCSS("transition-duration", "0s");
    await expect(launcher.locator(".label")).toHaveCSS("transition-duration", "0s");
    await expect(launcher.locator("svg")).toHaveCSS("transition-duration", "0s");
    await page.evaluate(() => scrollTo(0, 220));
    await expect(launcher).toHaveClass(/\bshort\b/);
    await launcher.click();
    await expect(launcher.locator(".spinner")).toBeVisible();
    await expect(launcher.locator(".spinner")).toHaveCSS("animation-name", "none");
    release();
    await expect(chat(page).dialog).toBeVisible();
  });
});

test("a Visitor who came back: app.js does not hold up the page", async ({ page }) => {
  await page.addInitScript((name) => localStorage.setItem(name, "{}"), `${storagePrefix(API)}id:wc_test`);
  let asked = 0;
  let showPicture = () => {};
  const picture = new Promise<void>((resolve) => (showPicture = resolve));
  const goto = page.goto.bind(page);
  // The page goes on loading until its picture is there, and by then Web chat has long started
  page.goto = async (url) => {
    await page.route("**/slow.png", async (route) => {
      await picture;
      await route.abort();
    });
    return goto(url, { waitUntil: "domcontentloaded" });
  };
  await visit(page, {
    app: () => {
      asked++;
      return new Promise(() => {});
    },
    html: { body: '<main><img src="/slow.png" alt=""></main>' },
  });
  const { launcher } = chat(page);
  await expect(launcher).toBeVisible();
  await page.waitForTimeout(500);
  expect(asked).toBe(0);
  showPicture();
  await page.waitForLoadState("load", { timeout: 5000 });
  await expect.poll(() => asked).toBe(1);
});

test("a tap while the page still loads: the chat does not wait for the page", async ({ page }) => {
  const goto = page.goto.bind(page);
  page.goto = async (url) => {
    await page.route("**/slow.png", () => {});
    return goto(url, { waitUntil: "domcontentloaded" });
  };
  await page.addInitScript((name) => localStorage.setItem(name, "{}"), `${storagePrefix(API)}id:wc_test`);
  await visit(page, { html: { body: '<main><img src="/slow.png" alt=""></main>' } });
  await chat(page).launcher.click();
  await expect(chat(page).dialog).toBeVisible();
  expect(await page.evaluate(() => document.readyState)).toBe("interactive");
});

test("opens, and chats, in a browser without Array.prototype.at", async ({ page }) => {
  await page.addInitScript(() => {
    delete (Array.prototype as { at?: unknown }).at;
    delete (String.prototype as { at?: unknown }).at;
  });
  const { errors, network } = await visit(page);
  const { sent } = await startChat(page, network);
  await expect(sent).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("the chat breaks while it opens: no broken panel stays, and the next click tries again", async ({ page }) => {
  const { errors } = await visit(page, {
    app: (route) =>
      route.fulfill({
        headers: { "access-control-allow-origin": "*" },
        contentType: "text/javascript",
        body: `export const mountV1 = (frame) => {
          const panel = document.createElement("div");
          panel.setAttribute("role", "dialog");
          panel.textContent = "Half a chat";
          panel.hidden = true;
          panel.style.cssText = "position:fixed;right:20px;bottom:20px;width:200px;height:200px";
          frame.container.append(panel);
          let calls = 0;
          return {
            open() {
              panel.hidden = false;
              if (!calls++) throw new Error("broken");
            },
            hide: () => (panel.hidden = true),
            handleKey() {},
          };
        };`,
      }),
  });
  const { launcher, dialog, notice } = chat(page);
  await launcher.click();
  await expect(notice).toHaveText("The chat could not be opened. Please try again.");
  await expect(dialog).toBeHidden();
  await expect(launcher).toHaveAttribute("aria-expanded", "false");
  await launcher.click();
  await expect(dialog).toBeVisible();
  expect(errors).toEqual([]);
});
