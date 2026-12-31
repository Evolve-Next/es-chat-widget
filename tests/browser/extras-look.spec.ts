/** Files and actions for everybody: axe in each state, small screens, zoom, right to left, forced colours. */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import type { Chat, PageOptions } from "./harness.ts";
import { chat, findings, startChat, visit } from "./harness.ts";
import type { Network } from "./network.ts";
import { giveDocument, givePhoto, giveSound, giveVideo, LINK, pdf, photo, PLACE, PROMPTS } from "./samples.ts";

test.use({ geolocation: { latitude: 28.6129, longitude: 77.2295 }, permissions: ["geolocation"] });

type State = (parts: Chat, network: Network, page: Page) => Promise<unknown>;

const pick = (parts: Chat, ...files: ReturnType<typeof pdf>[]) =>
  parts.host.locator("input[type=file]").setInputFiles(files);
const STATES: Record<string, State> = {
  "two replies from one person": async ({ launcher, host, received }, { api }, page) => {
    api.say(api.lead, "Welcome back.");
    api.say(api.lead, "We have your order.");
    const handle = api.handle.bind(api);
    api.handle = (request) => {
      const answer = handle(request);
      if (request.method === "GET" && request.path.split("?")[0]?.endsWith("/messages")) {
        const { messages } = answer.body.payload as { messages: { sender: string; sender_name?: string }[] };
        for (const message of messages) if (message.sender === "business") message.sender_name = "Rae";
      }
      return answer;
    };
    await page.reload();
    await launcher.click();
    await expect(received).toHaveCount(2);
    await expect(host.locator(".person")).toHaveText("Rae");
    await expect(host.locator(".person")).toBeVisible();
  },
  "received files": async ({ received }, { api }) => {
    for (const file of [givePhoto(api, { caption: "Front view" }), giveVideo(api), giveSound(api), giveDocument(api)])
      api.say(api.lead, file);
    api.say(api.lead, giveSound(api, { voice: true }));
    api.say(api.lead, { type: "image", image: { id: "media_gone", available: false } });
    await expect(received).toHaveCount(6);
    // They load when they are in view
    for (const picture of await received.locator(".picture").all()) {
      await picture.scrollIntoViewIfNeeded();
      await expect(picture.locator("img")).toBeVisible();
    }
  },
  "a video that plays": async ({ received }, { api }) => {
    api.say(api.lead, giveVideo(api));
    await received.getByRole("button", { name: "Play: Video" }).click();
    await expect(received.locator("video")).toBeVisible();
  },
  "places and links": async ({ received }, { api }) => {
    api.say(api.lead, PLACE);
    api.say(api.lead, LINK);
    await expect(received).toHaveCount(2);
  },
  "a photo on the whole screen": async ({ received, host }, { api }) => {
    api.say(api.lead, givePhoto(api, { caption: "Front view" }));
    await received.getByRole("button", { name: /^View photo/ }).click();
    await expect(host.locator(".viewer img")).toBeVisible();
  },
  "open choices": async ({ received }, { api }) => {
    for (const prompt of Object.values(PROMPTS)) api.say(api.lead, prompt);
    await expect(received).toHaveCount(4);
  },
  "choices made": async ({ received, sent }, { api }) => {
    api.say(api.lead, PROMPTS.buttons);
    await received.getByRole("button", { name: "Pro" }).click();
    api.say(api.lead, PROMPTS.csat);
    await received.getByRole("button", { name: "Good" }).click();
    await expect(sent.last()).toContainText("Sent");
  },
  "a list": async ({ host }, { api }) => {
    api.say(api.lead, PROMPTS.list);
    await expect(host.locator(".choice")).toHaveCount(4);
  },
  "a calendar": async ({ host }, { api }) => {
    api.say(api.lead, PROMPTS.date);
    await expect(host.locator("button.day")).toHaveCount(4);
  },
  "the choice of emoji": async ({ host }, { api }) => {
    api.say(api.lead, "Hi!");
    await host.locator(".business .bubble").click();
    await host.getByRole("button", { name: "React" }).click();
    await expect(host.locator(".emojis")).toBeVisible();
  },
  "the attach menu": async ({ host }) => {
    await host.getByRole("button", { name: "Chat menu" }).click();
    await expect(host.locator("#menu .menu-item:not([hidden])")).toHaveCount(5);
  },
  "files to send": async (parts) => {
    await pick(parts, photo(), pdf("brief.pdf"), { ...pdf("page.html"), mimeType: "text/html" });
    await expect(parts.host.locator(".tray img")).toBeVisible();
  },
  "files on their way": async (parts, network) => {
    const { host } = parts;
    network.api.files.verdicts.set("secret.pdf", "FILE_ENCRYPTED");
    network.api.files.scanMs = 0;
    await pick(parts, pdf("secret.pdf"));
    await host.getByRole("button", { name: "Send 1 file" }).click();
    await expect(host.locator(".upload .failure")).toBeVisible({ timeout: 10_000 });
    network.storage = new Promise(() => {});
    await pick(parts, photo(), pdf("a.pdf"), pdf("b.pdf"));
    await host.getByRole("button", { name: "Send 3 files" }).click();
    await expect(host.locator(".upload")).toHaveCount(4);
    await expect(host.getByRole("progressbar")).toHaveCount(2);
  },
  "a location to confirm": async ({ host }) => {
    await host.getByRole("button", { name: "Chat menu" }).click();
    await host.getByRole("menuitem", { name: "Location" }).click();
    await expect(host.locator(".location-sheet .map")).toBeVisible();
  },
};

const LOOKS: Record<string, PageOptions> = {
  default: {},
  dark: { html: { css: "body{background:#16181a;color:white}" } },
  "light brand colour": { settings: "light-colour" },
  "arabic, right to left": { settings: "arabic", html: { attributes: 'dir="rtl"' } },
};

const begin = async (page: Page, options: PageOptions = {}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { network, errors } = await visit(page, options);
  const parts = await startChat(page, network);
  return { ...parts, errors, network, input: parts.host.locator("input[type=file]") };
};
const reach = async (page: Page, state: State, options: PageOptions = {}) => {
  const parts = await begin(page, options);
  await state(parts, parts.network, page);
  return parts;
};

for (const [name, state] of Object.entries(STATES)) {
  for (const [look, options] of Object.entries(LOOKS)) {
    test(`axe finds nothing: ${name}, ${look}`, async ({ page }) => {
      const { errors, network } = await reach(page, state, options);
      await expect(chat(page).dialog.or(chat(page).host.locator(".viewer:not([hidden])")).first()).toHaveCSS(
        "color-scheme",
        look === "dark" ? "dark" : "light",
      );
      expect(await findings(page)).toEqual([]);
      expect(errors).toEqual([]);
      expect(network.api.violations).toEqual([]);
    });
  }
}

/** What does not fit into the chat, and what is too small for a finger. */
const problems = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector("es-webchat")!.shadowRoot!;
    const front = root.querySelector(".viewer:not([hidden])") ?? root.querySelector(".chooser:not([hidden])");
    const panel = root.querySelector(".panel")!;
    const frame = (front ?? panel).getBoundingClientRect();
    const found: string[] = [];
    const seen = [...(front ?? panel).querySelectorAll<HTMLElement>("*")].filter(
      (element) => element.getClientRects().length > 0 && !element.closest(".sr-only, svg"),
    );
    for (const element of seen) {
      const { left, right, width, height } = element.getBoundingClientRect();
      const label = `${element.tagName} ${element.className} ${element.textContent!.slice(0, 20)}`;
      if (left < frame.left - 1 || right > frame.right + 1) found.push(`outside: ${label}`);
      // The older links and small buttons inside a line of text are theirs
      if (!element.matches("button, input, .option") || element.matches(".jump")) continue;
      if (element.matches(".text-button:not(.upload *, .sheet *, .file-gone *), p")) continue;
      if (Math.round(Math.min(width, height)) < (element.matches("p, input") ? 1 : 44)) found.push(`small: ${label}`);
    }
    for (const scroller of (front ?? panel).querySelectorAll(".conversation, .sheet-scroll, .overlay-body")) {
      if (scroller.scrollWidth > scroller.clientWidth + 1) found.push(`scrolls sideways: ${scroller.className}`);
    }
    return found;
  });

const SCREENS = {
  "320 px wide": { width: 320, height: 568 },
  phone: { width: 390, height: 780 },
  "200% zoom": { width: 640, height: 400 },
};
for (const [screen, viewport] of Object.entries(SCREENS)) {
  test.describe(screen, () => {
    test.use({ viewport });
    for (const [name, state] of Object.entries(STATES)) {
      test(`everything fits: ${name}`, async ({ page }) => {
        await reach(page, state);
        expect(await problems(page)).toEqual([]);
      });
    }
  });
}

/** The on-screen keyboard shrinks the visual viewport only: media queries still see the whole screen. */
for (const height of [340, 280]) {
  test.describe(`360 px wide, ${height} px left by the keyboard`, () => {
    test.use({
      viewport: { width: 360, height: 640 },
      geolocation: { latitude: 28.6129, longitude: 77.2295 },
      permissions: ["geolocation"],
    });
    const fits = async (page: Page, selector: string) => {
      const box = await page.evaluate(
        ([what, left]) => {
          const root = document.querySelector("es-webchat")!.shadowRoot!;
          const panel = root.querySelector<HTMLElement>(".panel")!;
          panel.style.setProperty("--view-height", `${left}px`);
          const field = root.querySelector<HTMLElement>(what)!;
          field.focus();
          field.scrollIntoView({ block: "nearest" });
          const seen = field.getBoundingClientRect();
          const scroll = field.closest(".sheet-scroll")!.getBoundingClientRect();
          return {
            shown: Math.min(seen.bottom, scroll.bottom) - Math.max(seen.top, scroll.top),
            of: seen.height,
            send: root.querySelector(".sheet:not([hidden]) .primary")!.getBoundingClientRect().bottom,
            panel: panel.getBoundingClientRect().bottom,
            header: root.querySelector(".header")!.getBoundingClientRect().top,
          };
        },
        [selector, height] as const,
      );
      expect(box.shown).toBeGreaterThanOrEqual(box.of - 1);
      expect(box.send).toBeLessThanOrEqual(box.panel);
      expect(box.header).toBeGreaterThanOrEqual(0);
    };
    test("a caption can be read while it is typed", async ({ page }) => {
      const { input } = await begin(page);
      await input.setInputFiles([photo(), pdf("brief.pdf")]);
      await fits(page, ".tray .words");
    });
    test("the name of a location can be read while it is typed", async ({ page }) => {
      const { host } = await begin(page);
      await host.getByRole("button", { name: "Chat menu" }).click();
      await host.getByRole("menuitem", { name: "Location" }).click();
      await expect(host.locator(".location-sheet .map")).toBeVisible();
      await fits(page, ".location-sheet .words");
    });
  });
}

test("five files with captions leave a part of the messages in sight, and the buttons too", async ({ page }) => {
  const { host, input } = await begin(page);
  await input.setInputFiles(["a", "b", "c", "d", "e"].map((name) => pdf(`${name}.pdf`)));
  await expect(host.locator(".picked li")).toHaveCount(5);
  const height = async (selector: string) => (await host.locator(selector).boundingBox())!.height;
  expect(await height(".sheet-place")).toBeLessThanOrEqual((await height(".panel")) * 0.66);
  expect(await height(".conversation")).toBeGreaterThan(100);
  await expect(host.getByRole("button", { name: "Send 5 files" })).toBeInViewport({ ratio: 1 });
  // The last one can be reached
  const last = host.getByRole("textbox", { name: "Caption for e.pdf" });
  await last.focus();
  // WebKit scrolls only as far as the cursor by itself
  await last.evaluate((field) => field.scrollIntoView({ block: "nearest" }));
  await expect(last).toBeInViewport({ ratio: 1 });
});

/** As many characters as the contract allows, without a place to break the line. */
const long = (count: number) => "Wohnungsbesichtigungstermine".repeat(40).slice(0, count);
const LONG: Record<string, State> = {
  messages: async ({ received }, { api }) => {
    const titles = (count: number) =>
      Array.from({ length: count }, (_, at) => ({ id: `opt_long${at}`, title: long(20) }));
    const ask = (type: string, action: unknown) => ({
      type: "interactive",
      interactive: { type, header: { text: long(60) }, body: { text: long(200) }, action, footer: { text: long(60) } },
    });
    api.say(api.lead, ask("button", { buttons: titles(3).map((reply) => ({ type: "reply", reply })) }));
    api.say(api.lead, ask("csat", { options: titles(5) }));
    api.say(api.lead, ask("list", { button: long(20), sections: [{ title: long(20), rows: titles(2) }] }));
    api.say(api.lead, giveDocument(api, { filename: `${long(120)}.pdf` }));
    api.say(api.lead, { type: "location", location: { ...PLACE.location, name: long(90), address: long(200) } });
    await expect(received).toHaveCount(5);
  },
  "an open list": async ({ host }, { api }) => {
    const rows = Array.from({ length: 5 }, (_, at) => ({
      id: `opt_long${at}`,
      title: long(24),
      description: long(72),
    }));
    api.say(api.lead, {
      ...PROMPTS.list,
      interactive: {
        ...PROMPTS.list.interactive,
        action: {
          button: long(20),
          sections: [1, 2].map((id) => ({
            title: long(20),
            rows: rows.map((row) => ({ ...row, id: `${row.id}_${id}` })),
          })),
        },
      },
    });
    await expect(host.locator(".choice")).toHaveCount(10);
  },
  "files to send": async (parts) => {
    await pick(parts, pdf(`${long(120)}.pdf`), pdf("b.pdf"), { ...pdf(`${long(80)}.html`), mimeType: "text/html" });
    await expect(parts.host.locator(".picked li")).toHaveCount(2);
  },
};
test.describe("a wide font, 360 px, the longest words", () => {
  test.use({ viewport: { width: 360, height: 640 } });
  for (const [name, state] of Object.entries(LONG)) {
    test(`everything fits: ${name}`, async ({ page }) => {
      const settings = { ...wireFixtures.default, display_name: long(60) };
      const parts = await begin(page, { settings });
      // Every letter as wide as a W, whatever fonts this computer has
      await parts.host.evaluate((host) => {
        const style = document.createElement("style");
        style.textContent = "* { font-family: 'Liberation Mono', 'Courier New', monospace !important }";
        host.shadowRoot!.append(style);
      });
      await state(parts, parts.network, page);
      const isWide = await parts.host.locator(".name").evaluate((element) => {
        const widthOf = (text: string) => {
          const probe = document.createElement("span");
          probe.textContent = text;
          element.append(probe);
          const { width } = probe.getBoundingClientRect();
          probe.remove();
          return width;
        };
        return Math.abs(widthOf("iiiiiiii") - widthOf("WWWWWWWW")) < 1;
      });
      expect(isWide).toBe(true);
      expect(await problems(page)).toEqual([]);
    });
  }
});

test("right to left: files and choices follow, the calendar and a recording do not", async ({ page }) => {
  const { host, received, network } = await reach(page, STATES["open choices"]!, LOOKS["arabic, right to left"]);
  const { api } = network;
  const direction = () => received.last().evaluate((bubble) => getComputedStyle(bubble.closest(".message")!).direction);
  // The text of the question decides, not the page
  expect(await direction()).toBe("ltr");
  api.say(api.lead, { ...PROMPTS.list, interactive: { ...PROMPTS.list.interactive, body: { text: "أي قسم؟" } } });
  await expect(received.last()).toContainText("أي قسم؟");
  expect(await direction()).toBe("rtl");
  await expect(host.locator(".calendar")).toHaveCSS("direction", "ltr");
  api.say(api.lead, giveSound(api));
  await expect(received.last().locator(".player")).toHaveCSS("direction", "ltr");
  const attach = (await host.getByRole("button", { name: "Chat menu" }).boundingBox())!;
  const send = (await host.getByRole("button", { name: "Send message" }).boundingBox())!;
  expect(attach.x).toBeGreaterThan(send.x);
});

test("without motion nothing pulses, and with it the wait shows", async ({ page }) => {
  const { host, network } = await reach(page, STATES["received files"]!);
  const { api } = network;
  await page.route(/\/webchat\/files\//, () => {});
  api.say(api.lead, giveDocument(api, { filename: "slow.pdf" }));
  const button = host.getByRole("button", { name: "Download slow.pdf" });
  await button.click();
  await expect(button).toHaveClass(/busy/);
  await expect(button).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(button).toHaveCSS("animation-name", "wait");
});

test("forced colours: the chosen emoji still stands out", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "WebKit has no forced colours");
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  const { network } = await visit(page);
  const parts = await startChat(page, network);
  network.api.say(network.api.lead, "Hi!");
  await parts.received.click();
  await parts.host.getByRole("button", { name: "React" }).click();
  await parts.host.getByRole("button", { name: "Heart" }).click();
  await parts.host.getByRole("button", { name: "React" }).click();
  const colour = (selector: string) =>
    parts.host
      .locator(selector)
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await colour('.emoji[aria-pressed="true"]')).not.toBe(await colour('.emoji[aria-pressed="false"]'));
});

test("sound play triangle aligns with the text edge while keeping its 44 px touch area", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { network } = await visit(page);
  const { received, host } = await startChat(page, network);
  network.api.say(network.api.lead, "All prices with tax");
  network.api.say(network.api.lead, giveSound(network.api));
  await expect(received).toHaveCount(2);

  const metrics = await host.evaluate((el) => {
    const root = el.shadowRoot!;
    const textLeft = root.querySelector<HTMLElement>(".business .bubble")!.getBoundingClientRect().left;
    const play = root.querySelector<HTMLElement>(".player .play")!;
    const playBox = play.getBoundingClientRect();
    const triangle = play.querySelector<SVGPathElement>("svg path")!.getBoundingClientRect();
    return { textLeft, triangleLeft: triangle.left, width: playBox.width, height: playBox.height };
  });
  expect(Math.abs(metrics.triangleLeft - metrics.textLeft)).toBeLessThanOrEqual(2);
  expect(metrics.width).toBeGreaterThanOrEqual(44);
  expect(metrics.height).toBeGreaterThanOrEqual(44);
});

test("location fields use a bottom focus line and tray keeps equal spacing around Add more files", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { host } = await reach(page, STATES["a location to confirm"]!);
  const placeField = host.locator(".location-sheet .field.words").first();
  await placeField.focus();
  await expect(placeField).toHaveCSS("outline-style", "none");
  await expect(placeField).toHaveCSS("border-bottom-width", "2px");

  await host.getByRole("button", { name: "Cancel" }).click();
  await pick(chat(page), photo(), pdf("brief.pdf"), { ...pdf("page.html"), mimeType: "text/html" });
  await expect(host.locator(".tray")).toBeVisible();
  const gaps = await host.evaluate((el) => {
    const root = el.shadowRoot!;
    const scroll = root.querySelector<HTMLElement>(".tray .sheet-scroll")!.getBoundingClientRect();
    const more = root.querySelector<HTMLElement>(".tray > .text-button")!;
    const range = document.createRange();
    range.selectNodeContents(more);
    const text = range.getBoundingClientRect();
    const actions = root.querySelector<HTMLElement>(".tray .actions")!.getBoundingClientRect();
    return { above: text.top - scroll.bottom, below: actions.top - text.bottom };
  });
  expect(Math.abs(gaps.above - gaps.below)).toBeLessThanOrEqual(6);
});
