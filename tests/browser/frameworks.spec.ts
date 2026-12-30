// Pages whose framework owns, swaps or cleans up <body>
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { chat, embedCode, HOSTILE_CSS, SITE, visit } from "./harness.ts";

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
