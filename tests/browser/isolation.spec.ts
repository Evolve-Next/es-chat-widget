import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { chat, HOSTILE_CSS, visit } from "./harness.ts";

/** Place, size and every computed style of every element in the chat. */
const rendering = (page: Page) =>
  page.evaluate(async () => {
    const root = document.querySelector("es-webchat")!.shadowRoot!;
    await Promise.all(root.getAnimations().map((animation) => animation.finished));
    return [...root.querySelectorAll("*")].map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        element: `${element.tagName}.${element.getAttribute("class")}`,
        box: [x, y, width, height].map(Math.round),
        style: Object.fromEntries([...style].map((name) => [name, style.getPropertyValue(name)])),
      };
    });
  });

test("a page with hostile styles changes nothing about the chat", async ({ page, browser }) => {
  const clean = await browser.newPage();
  // Same scrollbar on both, so that the same place is the same number
  const css = "html{overflow-y:scroll}";
  // Direction is the one thing the chat takes over from the page, and the hostile page sets it to rtl
  await visit(clean, { settings: "formatted", html: { css: `${css}body{direction:rtl}` } });
  await visit(page, { settings: "formatted", html: { css: css + HOSTILE_CSS } });

  for (const each of [clean, page]) await expect(chat(each).launcher).toBeVisible();
  expect(await rendering(page)).toEqual(await rendering(clean));

  for (const each of [clean, page]) {
    await chat(each).launcher.click();
    await expect(chat(each).dialog).toBeVisible();
    await each.mouse.move(0, 0);
    // Belongs to the opening, and goes with its end
    await expect(each.locator("es-webchat .panel-shadow")).toHaveCount(0);
  }
  expect(await rendering(page)).toEqual(await rendering(clean));
  await clean.close();
});

test("the chat changes nothing about the page", async ({ page }) => {
  const state = () =>
    page.evaluate(() => {
      const body = document.body.cloneNode(true) as HTMLElement;
      // The one thing it adds
      body.querySelector("es-webchat")?.remove();
      return {
        styles: [...document.querySelectorAll("header, header *, main, main *, body, html")].map((element) => {
          const style = getComputedStyle(element);
          return [...style].map((name) => `${name}:${style.getPropertyValue(name)}`).join(";");
        }),
        sheets: document.styleSheets.length + document.adoptedStyleSheets.length,
        html: body.outerHTML,
        attributes: [...document.documentElement.attributes].map((attribute) => attribute.name),
        height: document.documentElement.scrollHeight,
        width: document.documentElement.scrollWidth,
        globals: Object.keys(window).filter((name) => /chat|easy/i.test(name)),
      };
    });
  await visit(page, { embeds: 0 });
  const before = await state();
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.src = "https://cdn.easysocial.in/webchat/v1/chat.js";
    script.dataset.widgetKey = "wc_test";
    document.head.append(script);
  });
  await chat(page).launcher.click();
  await expect(chat(page).dialog).toBeVisible();
  // One stylesheet rule hides the WhatsApp widget's launcher and nudge while Web chat is on the page
  expect(await state()).toEqual({ ...before, sheets: before.sheets + 1, globals: ["ESWebChat"] });
});

test("typing in the chat does not set off the page's shortcuts", async ({ page }) => {
  await visit(page, {
    html: {
      head: `<script>
        window.heard = [];
        for (const type of ["keydown", "keypress", "keyup", "input", "beforeinput", "paste", "focusin"]) {
          document.addEventListener(type, (e) => heard.push("document " + type));
          window.addEventListener(type, (e) => heard.push("window " + type));
        }
        for (const type of ["keydown", "keypress", "keyup"]) {
          document.addEventListener(type, (e) => { heard.push("capture " + type); e.preventDefault(); }, true);
        }
        document.addEventListener("keydown", (e) => { if (e.key === "/") document.getElementById("search").focus(); }, true);
      </script>`,
    },
  });
  const { launcher, field, dialog, menuButton } = chat(page);
  await launcher.click();
  await expect(field).toBeFocused();
  await page.evaluate(() => ((window as unknown as { heard: string[] }).heard.length = 0));
  await page.keyboard.type("Price / size?");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("k");
  await expect(field).toHaveValue("Price / size?\nk");
  await menuButton.click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const heard = await page.evaluate(() => (window as unknown as { heard: string[] }).heard);
  // Escape gives focus back to the launcher while the key is still down: its keyup belongs to the page again
  expect(heard.filter((entry) => !entry.endsWith("keyup") && !entry.endsWith("focusin"))).toEqual([]);

  await page.locator("#search").focus();
  await page.keyboard.press("a");
  expect(await page.evaluate(() => (window as unknown as { heard: string[] }).heard)).toContain("capture keydown");
});

test("HTML in business text shows as text", async ({ page }) => {
  let dialogs = 0;
  page.on("dialog", (dialog) => {
    dialogs++;
    return dialog.dismiss();
  });
  await visit(page, { settings: "html-in-text" });
  const { launcher, dialog, host } = chat(page);
  await launcher.click();
  await expect(dialog.getByRole("heading")).toHaveText("<b>Bold & Co</b>");
  await expect(host.locator(".bubble")).toHaveText(/<img src=x onerror="alert\(1\)"> <script>/);
  await expect(host.locator(".bubble a")).toHaveCount(0);
  expect(dialogs).toBe(0);
});

test("opening and closing leaves a scrolled page where it is", async ({ page }) => {
  await visit(page, { html: { css: "main{padding-bottom:3000px}" } });
  await expect(chat(page).launcher).toBeVisible();
  await page.evaluate(() => scrollTo(0, 900));
  await chat(page).launcher.click();
  await expect(chat(page).dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chat(page).launcher).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(900);
});

test("is not printed on the customer's page, closed or open", async ({ page }) => {
  await visit(page, { whatsapp: "left" });
  const { launcher, dialog } = chat(page);
  await expect(launcher).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(launcher).toBeHidden({ timeout: 1000 });
  await page.emulateMedia({ media: "screen" });
  await launcher.click();
  await expect(dialog).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(dialog).toBeHidden({ timeout: 1000 });
  // While Web chat runs on the page, the WhatsApp button stays hidden in print too; the page itself still prints
  await expect(page.locator(".es-chat-iconButton")).toBeHidden();
  await expect(page.locator("main")).toBeVisible();
});

test("a large page font size or odd page CSS does not change the button", async ({ page, browser }) => {
  const clean = await browser.newPage();
  const oddCss = `
    html { font-size: 48px !important; }
    body { font: italic 900 44px/4 "Comic Sans MS", fantasy !important; letter-spacing: 12px !important; word-spacing: 20px !important; }
    button { padding: 40px !important; border-radius: 999px !important; text-transform: uppercase !important; font-size: 50px !important; }
  `;
  await visit(clean);
  await visit(page, { html: { css: oddCss } });

  const cleanLauncher = chat(clean).launcher;
  const oddLauncher = chat(page).launcher;
  await expect(cleanLauncher).toBeVisible();
  await expect(oddLauncher).toBeVisible();

  const snapshot = (locator: typeof cleanLauncher) =>
    locator.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return {
        box: [x, y, width, height].map(Math.round),
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing,
        borderRadius: style.borderRadius,
        textTransform: style.textTransform,
      };
    });

  expect(await snapshot(oddLauncher)).toEqual(await snapshot(cleanLauncher));
  await clean.close();
});

test("the website's console stays empty, also when the chat opens again and again", async ({ page }) => {
  const said: string[] = [];
  page.on("console", (message) => said.push(message.text()));
  await visit(page);
  const { launcher, close, dialog } = chat(page);
  for (let time = 0; time < 3; time++) {
    await launcher.click();
    await expect(dialog).toBeVisible();
    await close.click();
    await expect(dialog).toBeHidden();
  }
  expect(said).toEqual([]);
});
