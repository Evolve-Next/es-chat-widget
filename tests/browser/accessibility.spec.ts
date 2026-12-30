import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import type { PageOptions } from "./harness.ts";
import { chat, focused, visit } from "./harness.ts";

const refuse = async (page: Page) => {
  const { launcher, field, unavailable } = chat(page);
  await launcher.click();
  await field.fill("Do you ship to Goa?");
  await field.press("Enter");
  await expect(unavailable).toBeVisible();
};

test.describe("axe finds nothing", () => {
  const states: Record<string, (page: Page) => Promise<void>> = {
    closed: async (page) => expect(chat(page).launcher).toBeVisible(),
    open: async (page) => {
      await chat(page).launcher.click();
      await expect(chat(page).field).toBeFocused();
    },
    menu: async (page) => {
      await chat(page).launcher.click();
      await chat(page).menuButton.click();
      await expect(chat(page).menu).toBeVisible();
    },
    unavailable: refuse,
  };
  const looks: Record<string, PageOptions> = {
    default: {},
    "light brand colour": { settings: "light-colour" },
    "arabic, right to left": { settings: "arabic", html: { attributes: 'dir="rtl"' } },
  };
  for (const [state, reach] of Object.entries(states)) {
    for (const [look, options] of Object.entries(looks)) {
      test(`${state}, ${look}`, async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await visit(page, options);
        await reach(page);
        const { violations } = await new AxeBuilder({ page }).include("es-webchat").analyze();
        expect(violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)])).toEqual([]);
      });
    }
  }
});

test("everything works by keyboard alone", async ({ page }) => {
  await visit(page);
  const { launcher, dialog, field, menuButton, menu, unavailable, starters } = chat(page);
  await expect(launcher).toBeVisible();
  await expect(launcher).toHaveAttribute("aria-expanded", "false");
  await page.locator("#buy").focus();
  await page.keyboard.press("Tab");
  await expect(launcher).toBeFocused();
  expect(await launcher.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("solid");

  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(field).toBeFocused();

  // Back through the starters, the privacy link and the conversation to the menu
  const back: (string | null)[] = [];
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press("Shift+Tab");
    back.push(await focused(page));
  }
  expect(back).toEqual([
    "Get support",
    "Talk to sales",
    "Book a demo",
    "View pricing",
    "Privacy Policy (opens in a new tab)",
    "Conversation",
    "Close chat",
    "Chat menu",
  ]);

  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  expect(await focused(page)).toContain("Continue on WhatsApp");
  await page.keyboard.press("ArrowDown");
  expect(await focused(page)).toContain("Privacy Policy");
  await page.keyboard.press("ArrowDown");
  expect(await focused(page)).toContain("Continue on WhatsApp");
  await page.keyboard.press("End");
  expect(await focused(page)).toContain("Privacy Policy");

  // Escape closes one thing at a time
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(menuButton).toBeFocused();
  await expect(dialog).toBeVisible();

  await starters.first().focus();
  await page.keyboard.press("Space");
  await expect(unavailable).toBeVisible();
  await expect(starters).toHaveCount(4);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(launcher).toBeFocused();
});

test("on a large screen the page stays in reach while the chat is open", async ({ page }) => {
  await visit(page);
  const { launcher, dialog } = chat(page);
  await launcher.click();
  await expect(dialog).toHaveAttribute("aria-modal", "false");
  await page.locator("#search").click();
  await page.keyboard.type("lamp");
  await expect(page.locator("#search")).toHaveValue("lamp");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
});

test("has the names, roles and description a screen reader needs", async ({ page }) => {
  await visit(page);
  await expect(page.locator("es-webchat")).toMatchAriaSnapshot(`
    - region "Web chat":
      - status
      - 'button "Open chat: Acme Support"'
  `);
  await chat(page).launcher.click();
  await expect(chat(page).dialog).toHaveAccessibleDescription("Hello! How can we help you?");
  await expect(page.locator("es-webchat")).toMatchAriaSnapshot(`
    - region "Web chat":
      - dialog "Acme Support":
        - heading "Acme Support" [level=2]
        - button "Chat menu"
        - button "Close chat"
        - group "Conversation":
          - text: Hello! How can we help you?
          - link "Privacy Policy (opens in a new tab)"
          - group "Suggested messages":
            - button "View pricing"
            - button "Book a demo"
            - button "Talk to sales"
            - button "Get support"
          - log "Messages"
        - textbox "Message"
        - button "Send message" [disabled]
        - paragraph: Powered by EasySocial
  `);
});

test("a refused message stays a draft, and the notice offers WhatsApp", async ({ page }) => {
  await visit(page);
  await refuse(page);
  const { field, host } = chat(page);
  await expect(field).toHaveValue("Do you ship to Goa?");
  await expect(field).toBeFocused();
  const log = host.getByRole("log");
  await expect(log).not.toContainText("Goa");
  await expect(log.getByRole("link", { name: /Continue on WhatsApp/ })).toHaveAttribute(
    "href",
    "https://wa.me/919876543210",
  );
});

test("follows the direction of the page, and of each text", async ({ page }) => {
  await visit(page, { settings: "arabic", html: { attributes: 'dir="rtl"' } });
  const { launcher, dialog, close, send, field, host } = chat(page);
  await launcher.click();
  const [panel, closing, sending, typing] = await Promise.all(
    [dialog, close, send, field].map(async (part) => (await part.boundingBox())!),
  );
  // Position is what the business chose, whatever the direction
  expect(panel!.x).toBe(20);
  expect(closing!.x - panel!.x).toBeLessThan(20);
  expect(sending!.x).toBeLessThan(typing!.x);
  expect(await host.locator(".header").evaluate((e) => getComputedStyle(e).padding)).toBe("12px 16px 12px 8px");
  await expect(host.locator(".bubble")).toHaveCSS("border-bottom-right-radius", "4px");
  await expect(host.locator(".attribution")).toHaveCSS("direction", "ltr");
  const direction = (selector: string) => host.locator(selector).evaluate((e) => getComputedStyle(e).direction);
  expect(await direction(".bubble")).toBe("rtl");
  expect(await direction(".starter:nth-child(3)")).toBe("ltr");
  await field.fill("Hello");
  expect(await direction(".field")).toBe("ltr");
});

test("holds still when the Visitor asks for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await visit(page);
  const { launcher, dialog } = chat(page);
  await launcher.click();
  await expect(dialog).toHaveCSS("animation-name", "none");
  await expect(page.locator("es-webchat .launcher")).toHaveCSS("transition-duration", "0s");
});

test("keeps its outlines in forced colours", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "WebKit has no forced colours");
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await visit(page);
  const { launcher, dialog, starters, menuButton, host } = chat(page);
  const hasVisibleBorder = (element: Element) => {
    const style = getComputedStyle(element);
    return style.borderTopWidth !== "0px" && style.borderTopColor !== style.backgroundColor;
  };
  expect(await launcher.evaluate(hasVisibleBorder)).toBe(true);
  await launcher.click();
  for (const part of [dialog, starters.first(), menuButton, host.locator(".bubble")]) {
    expect(await part.evaluate(hasVisibleBorder)).toBe(true);
  }
});
