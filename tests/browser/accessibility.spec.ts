import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { contrast } from "../../src/webchat/colour.ts";
import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import type { PageOptions } from "./harness.ts";
import {
  chat,
  draftBeforeClosing,
  embedCode,
  findings,
  focused,
  html,
  newNetwork,
  SITE,
  startChat,
  visit,
} from "./harness.ts";
import { giveDocument, giveSound, PROMPTS } from "./samples.ts";

/** The Visitor API of a business that takes no messages now. */
const unavailableNow = () => {
  const network = newNetwork();
  network.api.business.isAvailable = false;
  return network;
};

const refuse = (page: Page) => draftBeforeClosing(page, "Do you ship to Goa?");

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
    dark: { html: { css: "body{background:#16181a;color:white}" } },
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

test("code in a message is readable on a ground derived from the default blue", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const settings = {
    ...wireFixtures.formatted,
    appearance: { ...wireFixtures.formatted.appearance, business_bubble_color: "#2563EB" },
  };
  await visit(page, { settings });
  await chat(page).launcher.click();
  const colours = await chat(page)
    .host.locator(".panel")
    .evaluate((panel) => {
      const code = panel.querySelector(".bubble code")!;
      const hex = (rgb: string) =>
        "#" +
        rgb
          .match(/^rgb\((\d+), (\d+), (\d+)\)$/)!
          .slice(1)
          .map((c) => Number(c).toString(16).padStart(2, "0"))
          .join("");
      return { ground: hex(getComputedStyle(panel).backgroundColor), text: hex(getComputedStyle(code).color) };
    });
  expect(contrast(colours.ground, colours.text)).toBeGreaterThanOrEqual(4.5);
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

  // Back through the "+" menu, the starters, the conversation and the close button
  const back: (string | null)[] = [];
  for (let step = 0; step < 7; step++) {
    await page.keyboard.press("Shift+Tab");
    back.push(await focused(page));
  }
  expect(back).toEqual([
    "Chat menu",
    "Get support",
    "Talk to sales",
    "Book a demo",
    "View pricing",
    "Conversation",
    "Close chat",
  ]);

  await menuButton.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  expect(await focused(page)).toContain("Continue on WhatsApp");
  await page.keyboard.press("ArrowDown");
  expect(await focused(page)).toContain("Continue on WhatsApp");

  // Escape closes one thing at a time
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(menuButton).toBeFocused();
  await expect(dialog).toBeVisible();

  network.api.business.isAvailable = false;
  await starters.first().focus();
  await page.keyboard.press("Space");
  await expect(unavailable).toBeVisible();
  await expect(starters).toHaveCount(0);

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
        - button "Close chat"
        - group "Conversation":
          - text: Hello! How can we help you?
          - group "Suggested messages":
            - button "View pricing"
            - button "Book a demo"
            - button "Talk to sales"
            - button "Get support"
          - log "Messages"
        - button "Chat menu"
        - textbox "Message"
        - button "Send message"
        - paragraph:
          - text: Powered by EasySocial
          - link "Privacy Policy (opens in a new tab)"
  `);
});

test("a refused message stays a draft, and the notice offers WhatsApp", async ({ page }) => {
  await visit(page, { network: unavailableNow() });
  await refuse(page);
  const { unavailable, host } = chat(page);
  const log = host.getByRole("log");
  await expect(log).not.toContainText("Goa");
  await expect(unavailable.getByRole("link", { name: /Continue on WhatsApp/ })).toHaveAttribute(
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
  expect(panel!.x).toBe(0);
  expect(closing!.x - panel!.x).toBeLessThan(20);
  expect(sending!.x).toBeLessThan(typing!.x);
  expect(await host.locator(".header").evaluate((e) => getComputedStyle(e).padding)).toBe("14px 32px 6px 14px");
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
  for (const part of [dialog, starters.first(), menuButton, host.locator(".composer-box")]) {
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
  expect(starts).toHaveLength(5);
  expect(new Set(starts.map(Math.round)).size).toBe(1);
  // Each on one line
  for (const item of await menu.locator(".menu-item").all()) expect((await item.boundingBox())!.height).toBe(44);
});

for (const [side, field] of [
  ["business", "business_bubble_color"],
  ["visitor", "visitor_bubble_color"],
] as const) {
  test(`white ${side} colour stays readable on the page`, async ({ page }) => {
    const settings = {
      ...wireFixtures.default,
      appearance: { ...wireFixtures.default.appearance, [field]: "#FFFFFF" },
    };
    const { network } = await visit(page, { settings });
    await startChat(page, network);
    expect(await findings(page)).toEqual([]);
  });
}

for (const pageDir of ["rtl", "ltr"] as const) {
  test(`name, time, state and error stand at the edge of their message, on a page that is ${pageDir}`, async ({
    page,
  }) => {
    const { network } = await visit(page, { html: { attributes: `dir="${pageDir}"` } });
    const { api } = network;
    const { host, field, send, sent } = chat(page);
    const answers = host.locator(".message.business");
    await startChat(page, network);
    /** For each part: how far its words are from the left and from the right edge of the message. */
    const edges = (message: Locator, parts: string[]) =>
      message.evaluate((row, selectors) => {
        const own = row.getBoundingClientRect();
        return selectors.map((selector) => {
          const range = document.createRange();
          range.selectNodeContents(row.querySelector(selector)!);
          const { left, right } = range.getBoundingClientRect();
          return [left - own.left, own.right - right].map((space) => space < 3).join();
        });
      }, parts);
    const [atLeft, atRight] = ["true,false", "false,true"];
    for (const [text, edge] of [
      ["Hello", atLeft],
      ["مرحباً بكم", atRight],
    ] as const) {
      await field.fill(text);
      await send.click();
      await expect(sent.last().locator(".status")).toHaveText("Sent");
      expect(await edges(sent.last(), [".bubble", ".status"]), text).toEqual([edge, edge]);

      const count = await answers.count();
      api.say(api.lead, { type: "text", text: { body: text }, sender_name: "Maya" });
      api.say(api.lead, {
        ...PROMPTS.buttons,
        interactive: { ...PROMPTS.buttons.interactive, body: { text } },
      });
      await expect(answers).toHaveCount(count + 2);
      expect(await edges(answers.nth(count), [".bubble", ".person", "time"]), text).toEqual([edge, edge, edge]);
      expect(await edges(answers.nth(count + 1), [".bubble p", "time"]), text).toEqual([edge, edge]);
    }
    for (const [text, edge] of [
      ["Not this one", atLeft],
      ["ليس هذه", atRight],
    ] as const) {
      api.refuseNext("POST /messages", "VALIDATION_FAILED");
      await field.fill(text);
      await send.click();
      await expect(sent.last().locator(".failure")).toBeVisible();
      expect(await edges(sent.last(), [".bubble", ".failure"]), text).toEqual([edge, edge]);
    }
  });
}

for (const scheme of ["light", "dark"] as const) {
  test(`right-to-left page (${scheme}): button, opening, travel, close, foot, English strings, calendar, menu and files`, async ({
    page,
  }) => {
    const { network } = await visit(page, {
      settings: "arabic",
      html: {
        attributes: 'dir="rtl"',
        css: scheme === "dark" ? "body{background:#16181a;color:#fff}" : "",
      },
    });
    const { api } = network;
    const { launcher, dialog, close, field, send, menuButton, menu, received, sent, host } = chat(page);
    await expect(launcher).toBeVisible();
    await launcher.click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS("color-scheme", scheme);

    // Close button on the left side of the RTL header; foot line keeps English attribution LTR
    const panelBox = (await dialog.boundingBox())!;
    const closeBox = (await close.boundingBox())!;
    expect(closeBox.x - panelBox.x).toBeLessThan(20);
    await expect(host.locator(".attribution")).toHaveCSS("direction", "ltr");
    await expect(host.locator(".foot .attribution")).toHaveCSS("unicode-bidi", "plaintext");

    // Travelling words in RTL stay inside the panel and land cleanly
    await field.fill("مرحباً بكم");
    await send.click();
    await expect(sent).toContainText("Sent");
    await expect(sent.locator(".status")).toHaveCSS("unicode-bidi", "plaintext");

    // Calendar stays LTR, audio player stays LTR, document file and menu align cleanly
    api.say(api.lead, PROMPTS.date);
    api.say(api.lead, giveDocument(api, { filename: "guide.pdf" }));
    api.say(api.lead, giveSound(api));
    await expect(received).toHaveCount(3);
    await expect(host.locator(".calendar")).toHaveCSS("direction", "ltr");
    await expect(host.locator(".player")).toHaveCSS("direction", "ltr");
    await menuButton.click();
    await expect(menu).toBeVisible();
    await menuButton.click();
    await expect.poll(() => dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await findings(page)).toEqual([]);
  });
}

test("Hindi and Gujarati texts wrap within the column without clipping", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const settings = {
    ...wireFixtures.default,
    appearance: { ...wireFixtures.default.appearance, name: "श्री गणेश लैंप स्टोर" },
    welcome: {
      message: "नमस्ते! हस्तनिर्मित पीतल के लैंप और झूमर की डिलीवरी तीन से पाँच दिनों में की जाती है।",
      starters: ["कीमत और शिपिंग की जानकारी देखें", "ગુજરાતીમાં ઉત્પાદન અને ડિલિવરી વિશે પૂછો"],
    },
  };
  const { network } = await visit(page, { settings });
  const { api } = network;
  const parts = chat(page);
  await parts.launcher.click();
  await parts.starters.nth(1).click();
  await expect(parts.sent).toContainText("Sent");
  api.say(
    api.lead,
    "અમારા દરેક હાથથી બનાવેલા પિત્તળના લેમ્પનું સંપૂર્ણ પરીક્ષણ કરવામાં આવે છે અને મફત રિટર્ન ઉપલબ્ધ છે. ऑर्डर तीन दिनों में पहुँचता है।",
  );
  await expect(parts.received).toHaveCount(1);

  const metrics = await parts.host.locator(".panel").evaluate((panel) => {
    const blocks = [...panel.querySelectorAll<HTMLElement>(".welcome, .message .bubble")];
    return blocks.map((el) => {
      const s = getComputedStyle(el);
      return {
        overflowX: el.scrollWidth - el.clientWidth,
        overflowY: el.scrollHeight - el.clientHeight,
        fontSize: parseFloat(s.fontSize),
        lineHeight: parseFloat(s.lineHeight),
      };
    });
  });
  expect(metrics.length).toBeGreaterThanOrEqual(3);
  for (const m of metrics) {
    expect(m.overflowX).toBeLessThanOrEqual(1);
    expect(m.overflowY).toBeLessThanOrEqual(1);
    expect(m.lineHeight).toBeGreaterThanOrEqual(m.fontSize * 1.15);
  }
});

test("Tab key traps inside the chat in sensible order on a phone, and leaves to the page and returns on desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Desktop: Tab leaves the chat to the page and comes back
  await page.setViewportSize({ width: 1280, height: 800 });
  await visit(page);
  const parts = chat(page);
  await parts.launcher.click();
  await expect(parts.field).toBeFocused();
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Send message");
  await page.keyboard.press("Tab");
  expect(await focused(page)).toContain("Privacy Policy");
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBeNull();
  // Shift+Tab from Close chat leaves to the host page (#buy), and Tab returns into the chat
  await parts.close.focus();
  await page.keyboard.press("Shift+Tab");
  expect(await focused(page)).toBeNull();
  await expect(page.locator("#buy")).toBeFocused();
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Close chat");

  // Phone: Tab loops inside the chat in order and never escapes to the page behind
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page);
  const phoneParts = chat(page);
  await phoneParts.launcher.click();
  await phoneParts.close.focus();
  const order: (string | null)[] = [await focused(page)];
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    order.push(await focused(page));
  }
  expect(order).toEqual([
    "Close chat",
    "Conversation",
    "View pricing",
    "Book a demo",
    "Talk to sales",
    "Get support",
    "Chat menu",
    "Message",
    "Send message",
    "Privacy Policy (opens in a new tab)",
    "Close chat",
  ]);
  await page.keyboard.press("Shift+Tab");
  expect(await focused(page)).toContain("Privacy Policy");
});

test("focus ring is visible on controls in light, dark and forced colours, never cut off by page edge or top fade", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const modes: { name: string; css: string; forced: "none" | "active" }[] = [
    { name: "light", css: "", forced: "none" },
    { name: "dark", css: "body{background:#16181a;color:#fff}", forced: "none" },
    ...(browserName === "webkit" ? [] : [{ name: "forced", css: "", forced: "active" as const }]),
  ];
  for (const mode of modes) {
    await page.emulateMedia({ forcedColors: mode.forced, reducedMotion: "reduce" });
    const { network } = await visit(page, { html: { css: mode.css } });
    const { api } = network;
    const parts = chat(page);
    await parts.launcher.focus();
    await expect(parts.launcher).toHaveCSS("outline-style", "solid");
    await parts.launcher.click();

    await parts.field.fill("First question");
    await parts.field.press("Enter");
    await expect(parts.sent).toContainText("Sent");
    for (let i = 1; i <= 14; i++) api.say(api.lead, `Reply ${i} with a link https://example.com/${i}`);
    await expect(parts.received).toHaveCount(14);
    await parts.host.locator(".conversation").evaluate((el) => (el.scrollTop = el.scrollHeight));

    // Composer field focus indicator (box-shadow in light/dark, solid outline in forced colours)
    await parts.field.focus();
    const boxRing = await parts.host.locator(".composer-box").evaluate((el) => {
      const s = getComputedStyle(el);
      return { shadow: s.boxShadow, outline: s.outlineStyle };
    });
    expect(boxRing.shadow !== "none" || boxRing.outline === "solid", mode.name).toBe(true);

    // Tab into scrolled conversation: focused control clears the 28 px top fade and stays within panel edges
    await parts.close.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const ringCheck = await parts.host.locator(".panel").evaluate((panel) => {
      const root = panel.getRootNode() as ShadowRoot;
      const active = root.activeElement as HTMLElement | null;
      if (!active) return null;
      const p = panel.getBoundingClientRect();
      const conv = panel.querySelector(".conversation")!.getBoundingClientRect();
      const r = active.getBoundingClientRect();
      const s = getComputedStyle(active);
      return {
        outline: s.outlineStyle,
        inPanelX: r.left >= p.left && r.right <= p.right,
        belowFade: !active.closest(".conversation") || r.top >= conv.top + 27,
      };
    });
    expect(ringCheck, mode.name).toEqual({ outline: "solid", inPanelX: true, belowFade: true });

    await parts.field.focus();
    for (const label of ["send", "privacy"]) {
      await page.keyboard.press("Tab");
      const info = await parts.host.locator(".panel").evaluate((panel) => {
        const active = (panel.getRootNode() as ShadowRoot).activeElement as HTMLElement;
        const p = panel.getBoundingClientRect();
        const r = active.getBoundingClientRect();
        return {
          outline: getComputedStyle(active).outlineStyle,
          inPanel: r.left >= p.left + 2 && r.right <= p.right - 2 && r.bottom <= p.bottom - 2,
        };
      });
      expect(info, `${mode.name}:${label}`).toEqual({ outline: "solid", inPanel: true });
    }
  }
});
