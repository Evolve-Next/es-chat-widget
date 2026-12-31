import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { contrast } from "../../src/webchat/colour.ts";
import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import type { PageOptions } from "./harness.ts";
import { chat, embedCode, findings, focused, html, newNetwork, SITE, startChat, visit } from "./harness.ts";

/** The Visitor API of a business that takes no messages now. */
const unavailableNow = () => {
  const network = newNetwork();
  network.api.business.isAvailable = false;
  return network;
};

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
        await visit(page, { ...options, ...(state === "unavailable" ? { network: unavailableNow() } : {}) });
        await reach(page);
        expect(await findings(page)).toEqual([]);
      });
    }
  }
});

for (const settings of ["default", "light-colour"] as const) {
  test(`axe decides the contrast of text in the open chat, ${settings}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await visit(page, { settings });
    await chat(page).launcher.click();
    await expect(chat(page).field).toBeFocused();
    const results = await new AxeBuilder({ page }).include("es-webchat").withRules(["color-contrast"]).analyze();
    // What axe could not decide is in `incomplete`
    const undecided = results.incomplete.flatMap(({ nodes }) =>
      nodes.map((node) => `${node.target.flat().join(" ")}: ${node.any[0]?.data?.messageKey}`),
    );
    const decided = results.passes.flatMap(({ nodes }) => nodes.map((node) => node.target.flat().join(" ")));
    expect({ undecided, decided: decided.length > 0 }).toEqual({ undecided: [], decided: true });
  });
}

test("the suite's axe check notices unreadable text", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await visit(page);
  await chat(page).launcher.click();
  await expect(chat(page).field).toBeFocused();
  // Light grey on white, 1.6:1, in every place that shows text on white
  await chat(page).host.evaluate((host) => {
    for (const element of host.shadowRoot!.querySelectorAll<HTMLElement>(".privacy, .starter, .attribution"))
      element.style.color = "#cccccc";
  });
  const { violations } = await new AxeBuilder({ page }).include("es-webchat").analyze();
  expect(violations.map(({ id }) => id)).toContain("color-contrast");
  expect((await findings(page)).map(([id]) => id)).toContain("color-contrast");
});

test("code in a bubble is readable on the default blue", async ({ page }) => {
  const settings = {
    ...wireFixtures.formatted,
    appearance: { ...wireFixtures.formatted.appearance, business_bubble_color: "#2563EB" },
  };
  await visit(page, { settings });
  await chat(page).launcher.click();
  const colours = await chat(page)
    .host.locator(".bubble")
    .evaluate((bubble) => {
      // Paint both layers to get the colour that is really behind the text
      const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d")!;
      for (const element of [bubble, bubble.querySelector("code")!]) {
        context.fillStyle = getComputedStyle(element).backgroundColor;
        context.fillRect(0, 0, 1, 1);
      }
      const hex =
        "#" +
        [...context.getImageData(0, 0, 1, 1).data]
          .slice(0, 3)
          .map((c) => c.toString(16).padStart(2, "0"))
          .join("");
      return { hex, text: getComputedStyle(bubble).color };
    });
  expect(colours.text).toBe("rgb(255, 255, 255)");
  expect(contrast(colours.hex, "#ffffff")).toBeGreaterThanOrEqual(4.5);
});

// #767676 is the hardest case: only just readable on white (4.54:1), so nothing darkens it
for (const primary_color of ["#2563EB", "#FDE047", "#767676"]) {
  test(`text stays readable under the mouse and on coloured bubbles, ${primary_color}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { formatted } = wireFixtures;
    const appearance = { ...formatted.appearance, primary_color, business_bubble_color: primary_color };
    await visit(page, { settings: { ...formatted, appearance } });
    const { launcher, starters, menuButton, menu, host } = chat(page);
    await launcher.click();
    await expect(host.locator(".bubble code")).toBeVisible();
    await starters.first().hover();
    expect(await findings(page)).toEqual([]);
    await menuButton.click();
    await menu.getByRole("menuitem").first().hover();
    expect(await findings(page)).toEqual([]);
  });
}

test("everything works by keyboard alone", async ({ page }) => {
  const { network } = await visit(page);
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

  network.api.business.isAvailable = false;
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
      - 'button "Ask us, chat with Acme Support"'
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
  await visit(page, { network: unavailableNow() });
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

test("does not take focus from a field the Visitor went on to while app.js was loading", async ({ page }) => {
  await visit(page);
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(/app\.js/, async (route) => (await gate, route.fallback()));
  await chat(page).launcher.click();
  await page.locator("#search").click();
  await page.keyboard.type("lam");
  release();
  await expect(chat(page).dialog).toBeVisible();
  await page.keyboard.type("ps");
  await expect(page.locator("#search")).toHaveValue("lamps");
});

test("Enter that confirms an input method in Safari does not send", async ({ page }) => {
  const { network } = await visit(page);
  const { launcher, field, message } = chat(page);
  await launcher.click();
  await field.fill("こんにちは");
  // Safari ends the composition first, then fires this keydown: isComposing is false, keyCode is 229 (WebKit bug 165004)
  await field.evaluate((element) =>
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, composed: true, cancelable: true }),
    ),
  );
  await page.waitForTimeout(300);
  await expect(message).toHaveCount(0);
  await expect(field).toHaveValue("こんにちは");
  expect(network.api.leads).toEqual([]);
});

test("Escape that cancels an input method in Safari does not close the chat", async ({ page }) => {
  await visit(page);
  const { launcher, field, dialog } = chat(page);
  await launcher.click();
  const escape = (keyCode: number) =>
    field.evaluate(
      (element, code) =>
        element.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", keyCode: code, bubbles: true, composed: true }),
        ),
      keyCode,
    );
  await escape(229);
  await expect(dialog).toBeVisible();
  await escape(27);
  await expect(dialog).toBeHidden();
});

test.describe("focus", () => {
  const holdApp = async (page: Page) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/webchat\/v1\/app\.js/, async (route) => {
      await held;
      await route.fallback();
    });
    return () => release();
  };

  test("keyboard: Enter on the launcher moves focus to the message field, Escape brings it back", async ({ page }) => {
    await visit(page);
    const release = await holdApp(page);
    await chat(page).launcher.focus();
    await page.keyboard.press("Enter");
    release();
    await expect(chat(page).field).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(chat(page).launcher).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(chat(page).field).toBeFocused();
    expect(await focused(page)).toBe("Message");
  });

  test("a page that keeps focus in its field on a mouse press: the chat still takes focus", async ({ page }) => {
    await visit(page);
    await expect(chat(page).launcher).toBeVisible();
    await page.evaluate(() => document.addEventListener("mousedown", (event) => event.preventDefault(), true));
    await page.locator("#search").focus();
    await chat(page).launcher.click();
    await expect(chat(page).dialog).toBeVisible();
    await expect(chat(page).field).toBeFocused({ timeout: 2000 });
  });

  test("inside an iframe: does not take focus from the page around it", async ({ page }) => {
    await visit(page, { embeds: 0 });
    await page.route(`${SITE}frame`, (route) =>
      route.fulfill({ contentType: "text/html", body: html("", `<main>Frame</main>${embedCode()}`) }),
    );
    await page.route(`${SITE}outer`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: html("", `<input id="outer"><iframe src="/frame" width="600" height="700"></iframe>`),
      }),
    );
    const release = await holdApp(page);
    await page.goto(`${SITE}outer`);
    const inner = page.frameLocator("iframe").locator("es-webchat");
    await inner.getByRole("button", { name: /^Ask us, chat with / }).click();
    await page.locator("#outer").click();
    await page.keyboard.type("my na");
    release();
    await expect(inner.getByRole("dialog")).toBeVisible();
    await page.keyboard.type("me");
    await expect(page.locator("#outer")).toHaveValue("my name", { timeout: 2000 });
  });
});

test("the labels of the menu start at the same place, with and without an icon", async ({ page }) => {
  const { network } = await visit(page);
  const { menuButton, menu } = await startChat(page, network);
  await menuButton.click();
  const starts = await menu.evaluate((list) =>
    [...list.querySelectorAll(".menu-item")].map((item) => {
      const range = document.createRange();
      range.selectNodeContents(document.createTreeWalker(item, NodeFilter.SHOW_TEXT).nextNode()!);
      return range.getBoundingClientRect().x;
    }),
  );
  expect(starts).toHaveLength(4);
  expect(new Set(starts.map(Math.round)).size).toBe(1);
  // Each on one line
  for (const item of await menu.locator(".menu-item").all()) expect((await item.boundingBox())!.height).toBe(44);
});

for (const [side, field] of [
  ["business", "business_bubble_color"],
  ["visitor", "visitor_bubble_color"],
] as const) {
  test(`a bubble of the ${side} in the colour of the panel still has an edge`, async ({ page }) => {
    const settings = {
      ...wireFixtures.default,
      appearance: { ...wireFixtures.default.appearance, [field]: "#FFFFFF" },
    };
    const { network } = await visit(page, { settings });
    const { host, sent } = await startChat(page, network);
    const bubble = side === "business" ? host.locator("#welcome") : sent.locator(".bubble");
    const edge = await bubble.evaluate((element) => {
      const { borderTopColor, backgroundColor, boxShadow } = getComputedStyle(element);
      return { borderTopColor, backgroundColor, boxShadow };
    });
    expect(edge.backgroundColor).toBe("rgb(255, 255, 255)");
    expect(edge).not.toEqual({
      borderTopColor: "rgba(0, 0, 0, 0)",
      backgroundColor: "rgb(255, 255, 255)",
      boxShadow: "none",
    });
    // And one with a colour of its own needs none
    const other = side === "business" ? sent.locator(".bubble") : host.locator("#welcome");
    await expect(other).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  });
}
