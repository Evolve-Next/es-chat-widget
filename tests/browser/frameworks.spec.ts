// Pages whose framework owns, swaps or cleans up <body>
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { answerSettings } from "../../src/webchat/contract/fixtures.ts";
import { chat, earlyEmbed, embedCode, HOSTILE_CSS, html, openDocument, SITE, startChat, visit } from "./harness.ts";

const expectWorkingChat = async (page: Page) => {
  const { host, launcher, dialog } = chat(page);
  await expect(host).toHaveCount(1);
  await launcher.click();
  await expect(dialog).toBeVisible();
  expect(await host.evaluate((element) => element.parentElement === document.body)).toBe(true);
};

const removeChat = (page: Page) => page.evaluate(() => document.querySelector("es-webchat")!.remove());

test.describe("React 18 that renders the whole document (Next.js App Router 13/14, Remix)", () => {
  // The published files, unedited: react@18.3.1 and react-dom@18.3.1, umd/*.production.min.js
  const vendor = (file: string) => readFileSync(new URL(`./vendor/react-18.3.1/${file}`, import.meta.url), "utf8");

  const openPage = async (page: Page, tag = "") => {
    const { errors } = await visit(page, { embeds: 0 });
    const url = `${SITE}react`;
    await page.route(url, (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          `<!DOCTYPE html><html lang="en"><head><title>Shop</title></head><body><div id="app"><h1>Shop</h1></div>` +
          `<script>${vendor("react.production.min.js")}</script><script>${vendor("react-dom.production.min.js")}</script>` +
          `${tag}</body></html>`,
      }),
    );
    await page.goto(url);
    return errors;
  };

  const hydrate = (page: Page, title = "Shop") =>
    page.evaluate(async (heading) => {
      const { React, ReactDOM } = window as unknown as { React: any; ReactDOM: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
      const e = React.createElement;
      const before = document.getElementById("app");
      const errors: string[] = [];
      const view = (...more: unknown[]) =>
        e(
          "html",
          { lang: "en" },
          e("head", null, e("title", null, "Shop")),
          e("body", null, e("div", { id: "app" }, e("h1", null, heading)), ...more),
        );
      const root = ReactDOM.hydrateRoot(document, view(), {
        onRecoverableError: (error: Error) => errors.push(error.message),
      });
      Object.assign(window, { addToBody: () => root.render(view(e("footer", { id: "late" }, "Late"))) });
      await new Promise((resolve) => setTimeout(resolve, 500));
      return {
        errors,
        samePage: document.getElementById("app") === before,
        chat: !!document.querySelector("es-webchat"),
      };
    }, title);

  test("control: hydrates without the chat", async ({ page }) => {
    await openPage(page);
    expect(await hydrate(page)).toEqual({ errors: [], samePage: true, chat: false });
  });

  test("hydrates when the chat arrived first", async ({ page }) => {
    const errors = await openPage(page, embedCode());
    await expect(chat(page).launcher).toBeVisible();
    expect(await hydrate(page)).toEqual({ errors: [], samePage: true, chat: true });
    await expectWorkingChat(page);
    expect(errors).toEqual([]);
  });

  test("goes on when the chat arrives after hydration", async ({ page }) => {
    const errors = await openPage(page);
    expect(await hydrate(page)).toEqual({ errors: [], samePage: true, chat: false });
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.src = "https://cdn.easysocial.in/webchat/v1/chat.js";
      script.dataset.widgetKey = "wc_test";
      document.body.append(script);
    });
    await expect(chat(page).launcher).toBeVisible();
    await page.evaluate(() => (window as unknown as { addToBody(): void }).addToBody());
    await expect(page.locator("#late")).toBeVisible();
    await expectWorkingChat(page);
    expect(errors).toEqual([]);
  });

  for (const order of ["chat first", "React first"]) {
    test(`hydrates from a deferred script, ${order}`, async ({ page, browserName }) => {
      const held = () => {
        let release = () => {};
        const promise = new Promise<void>((resolve) => (release = resolve));
        return { promise, release: () => release() };
      };
      const react = held();
      const settings = held();
      await visit(page, {
        embeds: 0,
        api: async (route) => {
          await settings.promise;
          await route.fulfill({
            headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "X-Widget-Key" },
            json: answerSettings("default"),
          });
        },
      });
      await page.route(`${SITE}react*.js`, async (route) => {
        await react.promise;
        await route.fulfill({
          contentType: "text/javascript",
          body: vendor(new URL(route.request().url()).pathname.slice(1)),
        });
      });
      await page.route(`${SITE}react`, (route) =>
        route.fulfill({
          contentType: "text/html",
          body:
            `<!DOCTYPE html><html lang="en"><head><title>Shop</title><script defer src="/react.production.min.js"></script>` +
            `<script defer src="/react-dom.production.min.js"></script></head><body><div id="app"><h1>Shop</h1></div>${earlyEmbed(browserName)}</body></html>`,
        }),
      );
      await page.goto(`${SITE}react`, { waitUntil: "commit" });
      const ready = () => page.waitForFunction(() => "ReactDOM" in window && document.readyState === "complete");
      if (order === "chat first") {
        settings.release();
        await expect(chat(page).launcher).toBeVisible();
        expect(await page.evaluate(() => document.readyState)).toBe("interactive");
        react.release();
        await ready();
        expect(await hydrate(page)).toEqual({ errors: [], samePage: true, chat: true });
      } else {
        react.release();
        await ready();
        expect(await hydrate(page)).toEqual({ errors: [], samePage: true, chat: false });
        settings.release();
      }
      await expectWorkingChat(page);
      expect(await page.evaluate(() => document.getElementById("app")!.textContent)).toBe("Shop");
    });
  }

  for (const order of ["chat first", "React first"]) {
    test(`StrictMode, whole document, ${order}`, async ({ page }) => {
      const inline = ["react.production.min.js", "react-dom.production.min.js"]
        .map(vendor)
        .map((code) => `<script>${code.replaceAll("</script", "<\\/script")}</script>`)
        .join("");
      const visited = await openDocument(
        page,
        html("", `<div id="app"><h1>Shop</h1></div>${inline}${order === "chat first" ? embedCode() : ""}`),
      );
      if (order === "chat first") {
        await expect(chat(page).launcher).toBeVisible();
        await page.waitForTimeout(1000);
      }
      const recovered = await page.evaluate(async () => {
        const { React, ReactDOM } = window as unknown as { React: any; ReactDOM: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
        const e = React.createElement;
        const problems: string[] = [];
        const view = (more?: unknown) =>
          e(
            React.StrictMode,
            null,
            e(
              "html",
              { lang: "en" },
              e("head", null, e("title", null, "Shop")),
              e("body", null, e("div", { id: "app" }, e("h1", null, "Shop")), more),
            ),
          );
        const root = ReactDOM.hydrateRoot(document, view(), {
          onRecoverableError: (error: Error) => problems.push(error.message),
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        root.render(view(e("footer", { id: "late" }, "Late")));
        await new Promise((resolve) => setTimeout(resolve, 100));
        root.render(view());
        return problems;
      });
      expect(recovered).toEqual([]);
      if (order === "React first") {
        await page.evaluate(() => {
          const script = document.createElement("script");
          script.src = "https://cdn.easysocial.in/webchat/v1/chat.js";
          script.dataset.widgetKey = "wc_test";
          document.head.append(script);
        });
      }
      await chat(page).launcher.click();
      await expect(chat(page).dialog).toBeVisible();
      await expect(chat(page).host).toHaveCount(1);
      expect(visited.errors).toEqual([]);
      expect(visited.console.filter((line) => /Warning|hydrat/i.test(line))).toEqual([]);
    });
  }

  test("comes back when React throws the page away for a mistake of its own", async ({ page }) => {
    await openPage(page, embedCode());
    await expect(chat(page).launcher).toBeVisible();
    const result = await hydrate(page, "Another title than the server's");
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result).toMatchObject({ samePage: false, chat: true });
    await expectWorkingChat(page);
  });
});

test("survives a site that swaps its body, as some frameworks do between pages", async ({ page }) => {
  await visit(page, { html: { css: HOSTILE_CSS } });
  await expect(chat(page).launcher).toBeVisible();
  // More often than a page may take out the element itself
  for (let visits = 0; visits < 8; visits++) {
    await page.evaluate(() => {
      const next = document.createElement("body");
      next.textContent = "Next page";
      document.body.replaceWith(next);
    });
    await expect(chat(page).host).toHaveCount(1);
  }
  await chat(page).launcher.click();
  await expect(chat(page).dialog).toBeVisible();
  expect(page.url()).toBe(SITE);
});

test("survives a body restored from a copy, as Turbo does on Back", async ({ page }) => {
  await visit(page);
  await expect(chat(page).launcher).toBeVisible();
  await page.evaluate(() => {
    const copy = document.body.cloneNode(true);
    document.body.replaceWith(document.createElement("body"));
    document.body.replaceWith(copy);
  });
  await expectWorkingChat(page);
});

test("keeps the open chat and its draft when the page empties its body", async ({ page }) => {
  await visit(page);
  const { launcher, field, dialog, host } = chat(page);
  await launcher.click();
  await field.fill("Do you ship to Goa?");
  await page.evaluate(() => (document.body.innerHTML = "<main>Drawn by the client</main>"));
  await expect(host).toHaveCount(1);
  await expect(dialog).toBeVisible();
  await expect(field).toHaveValue("Do you ship to Goa?");
});

test.describe("a page that rebuilds its body", () => {
  test("six page views in a minute that refill the same body (htmx hx-boost) keep the chat", async ({ page }) => {
    const { console } = await visit(page);
    await expect(chat(page).launcher).toBeVisible();
    for (let view = 1; view <= 6; view++) {
      await page.evaluate((n) => (document.body.innerHTML = `<main><h1>Page ${n}</h1></main>`), view);
      await page.waitForTimeout(300);
    }
    expect(console.filter((line) => line.startsWith("[Web chat] Hidden"))).toEqual([]);
    await expect(chat(page).launcher).toBeVisible();
  });

  test("a page that answers the chat with a fresh body each time does not hang", async ({ page }) => {
    await visit(page, {
      html: {
        head: `<script>
          window.swaps = 0;
          new MutationObserver(() => {
            // The cap keeps this test alive; without it the tab freezes
            if (!document.querySelector("body > es-webchat") || swaps >= 2000) return;
            swaps++;
            const clean = document.createElement("body");
            clean.textContent = "Restored";
            document.body.replaceWith(clean);
          }).observe(document, { childList: true, subtree: true });
        </script>`,
      },
    });
    await expect.poll(() => page.evaluate("swaps")).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate("swaps")).toBeLessThan(50);
  });

  test("typing goes on in the chat when the body is swapped", async ({ page }) => {
    await visit(page);
    await chat(page).launcher.click();
    await expect(chat(page).field).toBeFocused();
    await page.keyboard.type("Do you ");
    await page.evaluate(() => {
      const next = document.createElement("body");
      next.textContent = "Next";
      document.body.replaceWith(next);
    });
    await expect(chat(page).host).toHaveCount(1);
    await expect(chat(page).field).toHaveValue("Do you ");
    await page.keyboard.type("ship?");
    await expect(chat(page).field).toHaveValue("Do you ship?", { timeout: 2000 });
  });

  test("300 swaps leave one chat, no more listeners, and no old bodies in memory", async ({ page, browserName }) => {
    await page.addInitScript(() => {
      const counts = { listeners: 0, observers: 0 };
      Object.assign(window, { counts });
      const add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<typeof add>) {
        counts.listeners++;
        return add.apply(this, args);
      };
      const Real = MutationObserver;
      window.MutationObserver = class extends Real {
        constructor(callback: MutationCallback) {
          super(callback);
          counts.observers++;
        }
      };
    });
    const { errors } = await visit(page, { whatsapp: "right" });
    await chat(page).launcher.click();
    await expect(chat(page).dialog).toBeVisible();
    const result = await page.evaluate(async () => {
      const w = window as unknown as { counts: object; old: WeakRef<object>[] };
      const before = JSON.stringify(w.counts);
      w.old = [];
      for (let i = 0; i < 300; i++) {
        w.old.push(new WeakRef(document.body));
        const next = document.createElement("body");
        next.innerHTML = "<main>x</main>";
        document.body.replaceWith(next);
        await new Promise((resolve) => setTimeout(resolve));
        // The chat tells a pause by a message (page.ts), and a busy WebKit can run many timers before it delivers one
        await new Promise((resolve) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = resolve;
          port2.postMessage(null);
        });
      }
      return { before, after: JSON.stringify(w.counts), chats: document.querySelectorAll("es-webchat").length };
    });
    expect(result.after).toBe(result.before);
    expect(result.chats).toBe(1);
    await page.keyboard.press("Tab");
    await chat(page).close.click();
    await expect(chat(page).launcher).toBeVisible();
    expect(errors).toEqual([]);
    if (browserName !== "chromium") return;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
    const alive = await page.evaluate(
      () => (window as unknown as { old: WeakRef<object>[] }).old.filter((ref) => ref.deref()).length,
    );
    expect(alive).toBeLessThan(5);
  });

  test("a busy page: cost of 2000 rounds of adding and removing children of body", async ({ page }) => {
    await visit(page, { embeds: 0, html: { body: `<main>${"<div><p><b>x</b></p></div>".repeat(7000)}</main>` } });
    const measure = () =>
      page.evaluate(async () => {
        const start = performance.now();
        for (let i = 0; i < 2000; i++) {
          const toast = document.createElement("i");
          document.body.append(toast);
          await Promise.resolve();
          toast.remove();
          await Promise.resolve();
        }
        return performance.now() - start;
      });
    await measure();
    const without = await measure();
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.src = "https://cdn.easysocial.in/webchat/v1/chat.js";
      script.dataset.widgetKey = "wc_test";
      document.head.append(script);
    });
    await expect(chat(page).launcher).toBeVisible();
    const withChat = await measure();
    expect((withChat - without) / 4000).toBeLessThan(1);
  });

  test("a page that answers a moment later, with a fresh body each time, wins too", async ({ page }) => {
    const { console } = await visit(page, {
      html: {
        head: `<script>
          window.swaps = 0;
          new MutationObserver(() => {
            if (document.querySelector("body > es-webchat")) setTimeout(() => {
              swaps++;
              document.body.replaceWith(document.createElement("body"));
            });
          }).observe(document, { childList: true, subtree: true });
        </script>`,
      },
    });
    const hidden = "[Web chat] Hidden: the page keeps removing the chat.";
    await expect.poll(() => console, { timeout: 25_000 }).toContain(hidden);
    const swaps = await page.evaluate("swaps");
    await page.waitForTimeout(300);
    expect(await page.evaluate("swaps")).toBe(swaps);
    await expect(chat(page).host).toHaveCount(0);
  });

  test("focus stays where the page put it", async ({ page }) => {
    await visit(page);
    await chat(page).launcher.click();
    await expect(chat(page).field).toBeFocused();
    await page.evaluate(() => {
      document.body.innerHTML = '<input id="next">';
      document.getElementById("next")!.focus();
    });
    await expect(chat(page).host).toHaveCount(1);
    await page.waitForTimeout(100);
    await expect(page.locator("#next")).toBeFocused();
  });
});

test("gives way to a page that keeps removing it", async ({ page }) => {
  const { errors, console } = await visit(page);
  await expect(chat(page).launcher).toBeVisible();
  for (let round = 0; round < 5; round++) {
    await removeChat(page);
    await expect(chat(page).host).toHaveCount(1);
  }
  await removeChat(page);
  await expect.poll(() => console).toContain("[Web chat] Hidden: the page keeps removing the chat.");
  await expect(chat(page).host).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a page that took the chat out for good: no presence, no polling behind its back", async ({ page }) => {
  await page.clock.install();
  const { network } = await visit(page);
  const { api } = network;
  await startChat(page, network);
  for (let index = 0; index < 8; index++) {
    await page.evaluate(() => document.querySelector("es-webchat")?.remove());
    await page.waitForTimeout(50);
  }
  await expect(page.locator("es-webchat")).toHaveCount(0);
  await page.waitForTimeout(300);
  const beats = api.lead.heartbeats.length;
  const requests = api.requests.length;
  await page.clock.runFor(95_000);
  await page.waitForTimeout(300);
  expect({ sockets: api.lead.sockets.size, beats: api.lead.heartbeats.length - beats }).toEqual({
    sockets: 0,
    beats: 0,
  });
  expect(api.requests).toHaveLength(requests);
});

test("a page that takes the chat out for good while app.js loads: it does not start", async ({ page }) => {
  const { network } = await visit(page);
  const { launcher } = chat(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/webchat\/v1\/app\.js/, async (route) => {
    await held;
    await route.fallback();
  });
  await launcher.click();
  for (let index = 0; index < 8; index++) {
    await page.evaluate(() => document.querySelector("es-webchat")?.remove());
    await page.waitForTimeout(50);
  }
  await expect(page.locator("es-webchat")).toHaveCount(0);
  const loaded = page.waitForResponse(/\/webchat\/v1\/app\.js/);
  release();
  await loaded;
  await page.waitForTimeout(500);
  expect(network.api.requests).toEqual([]);
});

test("gives way to a page that removes only the chat, however slowly", async ({ page }) => {
  await page.clock.install();
  const { console } = await visit(page);
  await expect(chat(page).launcher).toBeVisible();
  for (let round = 0; round < 5; round++) {
    await removeChat(page);
    await expect(chat(page).host).toHaveCount(1);
    await page.clock.runFor(10 * 60_000);
  }
  await removeChat(page);
  await expect.poll(() => console).toContain("[Web chat] Hidden: the page keeps removing the chat.");
  await expect(chat(page).host).toHaveCount(0);
});

test("a page that removes it at once, every time, does not hang", async ({ page }) => {
  await visit(page, {
    html: {
      head: `<script>
        window.removed = 0;
        new MutationObserver(() => document.querySelectorAll("es-webchat").forEach((e) => (removed++, e.remove())))
          .observe(document, { childList: true, subtree: true });
      </script>`,
    },
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { removed: number }).removed)).toBe(6);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { removed: number }).removed)).toBe(6);
  await expect(chat(page).host).toHaveCount(0);
});
