import { expect, test } from "@playwright/test";

import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import { chat, findings, startChat, visit } from "./harness.ts";
import { photo } from "./samples.ts";

test("website colours are read again on opening, independent of the device", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await visit(page);
  const { launcher, dialog, close } = chat(page);
  for (const [body, root, scheme, result] of [
    ["white", "black", "dark", "light"],
    ["rgb(35,40,52)", "white", "light", "dark"],
    ["rgba(0,0,0,.49)", "white", "dark", "light"],
    ["rgba(0,0,0,.5)", "white", "light", "dark"],
    ["transparent", "oklch(20% 0.02 85)", "light", "dark"],
    ["color(srgb 1 1 1)", "black", "dark", "light"],
    ["transparent", "transparent", "dark", "dark"],
    ["transparent", "transparent", "normal", "light"],
  ] as const) {
    await page.evaluate(
      ([body, root, scheme]) => {
        document.body.style.backgroundColor = body;
        document.documentElement.style.backgroundColor = root;
        document.documentElement.style.colorScheme = scheme;
      },
      [body, root, scheme] as const,
    );
    await launcher.click();
    await expect(dialog).toHaveCSS("color-scheme", result);
    await close.click();
  }
});

for (const color_scheme of ["light", "dark"] as const)
  test(`the business can force ${color_scheme} on both surfaces`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const settings = { ...wireFixtures.default, appearance: { ...wireFixtures.default.appearance, color_scheme } };
    await visit(page, { settings, html: { css: `body{background:${color_scheme === "dark" ? "white" : "black"}}` } });
    const { launcher, dialog, host } = chat(page);
    await launcher.focus();
    await expect(launcher).toHaveCSS("outline-style", "solid");
    await launcher.click();
    await expect(dialog).toHaveCSS("color-scheme", color_scheme);
    await expect(host.locator(".viewer")).toHaveCSS("color-scheme", color_scheme);
    expect(await findings(page)).toEqual([]);
  });

test("pointing, tapping and Tab reveal details without moving the text", async ({ page }) => {
  await page.clock.install();
  const { network } = await visit(page);
  const { host, received, field } = await startChat(page, network);
  network.api.say(network.api.lead, "Ready for collection.");
  await expect(received).toBeVisible();
  // Let the 260 ms answer rise settle before measuring whether hover/focus shifts the text
  await page.evaluate(() =>
    Promise.all(
      document
        .querySelector("es-webchat")!
        .shadowRoot!.getAnimations()
        .map((a) => a.finished.catch(() => {})),
    ),
  );
  const extra = host.locator(".business .extra");
  const before = await received.boundingBox();
  await page.clock.pauseAt(new Date(Date.now() + 3000));
  await received.hover();
  await page.clock.runFor(349);
  expect(await extra.evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
  await page.clock.runFor(1);
  await expect(extra).toHaveCSS("opacity", "1");
  expect(await received.boundingBox()).toEqual(before);
  expect((await extra.locator("time").boundingBox())!.x).toBe(before!.x);
  await field.hover();
  await expect(extra).toHaveCSS("opacity", "0");
  await received.click();
  await expect(extra).toHaveCSS("opacity", "1");
  await received.click();
  await expect(extra).toHaveCSS("opacity", "0");
  await received.click();
  await page.locator("#search").click();
  await expect(extra).toHaveCSS("opacity", "0");
  await host.locator(".conversation").focus();
  await page.keyboard.press("Tab");
  await expect(extra.getByRole("button")).toBeFocused();
  await expect(extra).toHaveCSS("opacity", "1");
  expect(await received.boundingBox()).toEqual(before);
});

test("only the latest visitor status shows and a quick send stays quiet", async ({ page }) => {
  await page.clock.install();
  const { network } = await visit(page);
  const { field, sent } = await startChat(page, network);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/webchat\/messages$/, async (route) => {
    if (route.request().method() === "POST") await held;
    await route.fallback();
  });
  await field.fill("Another");
  await page.clock.pauseAt(new Date(Date.now() + 3000));
  await field.press("Enter");
  const pending = sent.last().locator(".status");
  await expect(pending).toHaveText("Sending…");
  await expect(pending).toHaveClass(/sr-only/);
  await page.clock.runFor(1001);
  await expect(pending).not.toHaveClass(/sr-only/);
  expect(await sent.first().locator(".status").textContent()).toBe("Sent");
  await expect(sent.first().locator(".status")).toHaveCSS("clip-path", "inset(50%)");
  release();
  await expect(pending).toHaveText("Sent");
});

test("every unsent visitor message says its true state: rate-limited, offline, and failed", async ({ page }) => {
  await page.clock.install();
  const { network } = await visit(page);
  const { api } = network;
  const { field, sent } = await startChat(page, network);

  // 1. Rate-limited: immediately states that it waits and goes out by itself, then goes out automatically
  api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
  await field.fill("One too many");
  await field.press("Enter");
  const limited = sent.last().locator(".status");
  await expect(limited).toHaveText("Waiting. It goes out by itself.");
  await expect(limited).not.toHaveClass(/sr-only/);
  await page.clock.runFor(13_000);
  await expect(sent.last().locator(".status")).toHaveText("Sent");

  // 2. Offline: immediately uses the same waiting text on every unsent message, including earlier ones in .past
  await page.context().setOffline(true);
  await field.fill("Offline one");
  await field.press("Enter");
  await field.fill("Offline two");
  await field.press("Enter");
  for (const row of [sent.nth(-2), sent.last()]) {
    const status = row.locator(".status");
    await expect(status).toHaveText("Waiting. It goes out by itself.");
    await expect(status).not.toHaveClass(/sr-only/);
    await expect(status).toHaveCSS("clip-path", "none");
  }
  await page.context().setOffline(false);
  await expect(sent.last().locator(".status")).toHaveText("Sent", { timeout: 15_000 });

  // 3. Refused for good vs retryable failure
  api.refuseNext("POST /messages", "VALIDATION_FAILED");
  await field.fill("Not accepted");
  await field.press("Enter");
  await expect(sent.last().locator(".failure")).toHaveText("This message was not accepted. Please change it.");
  await expect(sent.last().getByRole("button", { name: "Edit" })).toBeVisible();
  await expect(sent.last().getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("selection and interactive controls do not toggle message details", async ({ page }) => {
  const { network } = await visit(page);
  const { received, host } = await startChat(page, network);
  network.api.say(network.api.lead, "See https://example.com");
  await received.evaluate((el: HTMLElement) => {
    const selection = window.getSelection()!;
    selection.selectAllChildren(el);
    el.click();
    selection.removeAllRanges();
    const link = el.querySelector("a")!;
    link.addEventListener("click", (event) => event.preventDefault());
    link.click();
  });
  await expect(host.locator(".asked")).toHaveCount(0);
});

test("a visitor file keeps its proportions and only the caption takes heading type", async ({ page }) => {
  const { network } = await visit(page);
  const { host, sent } = await startChat(page, network);
  await host.locator("input[type=file]").setInputFiles(photo());
  await host.locator(".tray textarea").fill("The shade");
  await host.getByRole("button", { name: "Send 1 file" }).click();
  const picture = sent.last().locator(".picture");
  await expect(picture).toBeVisible({ timeout: 15000 });
  const box = (await picture.boundingBox())!;
  expect(box.width).toBe((await sent.last().boundingBox())!.width);
  expect(box.height).toBeLessThanOrEqual(480);
  await expect(sent.last()).not.toHaveClass(/heading/);
  await expect(sent.last().locator(".caption")).toHaveCSS("font-size", "24px");
});

for (const scheme of ["light", "dark"] as const) {
  test(`reaction button and time never cover message text above (${scheme}, hover and picker open)`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    const { network } = await visit(page, {
      html: { css: scheme === "dark" ? "body{background:#16181a;color:#fff}" : "" },
    });
    const { received, host } = await startChat(page, network);
    network.api.say(network.api.lead, "Your oak lamp is ready for dispatch.");
    await expect(received).toHaveCount(1);
    const row = host.locator(".message.business");
    await received.click();
    const react = row.locator(".react");
    await expect(react).toBeVisible();

    const checkNoCover = async (label: string) => {
      const m = await row.evaluate((item) => {
        const bubble = item.querySelector<HTMLElement>(".bubble")!;
        const extra = item.querySelector<HTMLElement>(".extra")!.getBoundingClientRect();
        const time = item.querySelector<HTMLElement>(".extra time")!.getBoundingClientRect();
        const btn = item.querySelector<HTMLElement>(".react")!;
        const btnBg = getComputedStyle(btn).backgroundColor;
        const face = getComputedStyle(btn, "::before");
        const faceHeight = parseFloat(face.height);
        const btnBox = btn.getBoundingClientRect();
        const faceTop = btnBox.top + (btnBox.height - faceHeight) / 2;
        return {
          textBottom: bubble.getBoundingClientRect().bottom,
          extraTop: extra.top,
          timeTop: time.top,
          faceTop,
          btnBg,
        };
      });
      expect(m.btnBg, `${label}: button background must stay transparent`).toBe("rgba(0, 0, 0, 0)");
      expect(m.extraTop, `${label}: extra bar starts below message text`).toBeGreaterThanOrEqual(m.textBottom - 1);
      expect(m.timeTop, `${label}: time starts below message text`).toBeGreaterThanOrEqual(m.textBottom - 1);
      expect(m.faceTop, `${label}: smiley face starts below message text`).toBeGreaterThanOrEqual(m.textBottom - 1);
    };

    await react.hover();
    await checkNoCover("hover");
    await react.click();
    await expect(host.locator(".emojis")).toBeVisible();
    await checkNoCover("picker open");
  });
}

test("closed on first screen keeps 24 px between welcome heading and closed line", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { network } = await visit(page);
  network.api.business.isAvailable = false;
  const { launcher, host } = chat(page);
  await launcher.click();
  await expect(host.locator(".unavailable")).toBeVisible();
  const gap = await host.evaluate((el) => {
    const root = el.shadowRoot!;
    const welcome = root.querySelector<HTMLElement>(".welcome")!.getBoundingClientRect();
    const closed = root.querySelector<HTMLElement>(".unavailable")!.getBoundingClientRect();
    return closed.top - welcome.bottom;
  });
  expect(Math.round(gap)).toBe(24);
});

for (const [label, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`failed message puts error on its own line and starts actions together below (${label})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize(viewport);
    const { network } = await visit(page);
    network.api.refuseNext("POST /conversations", "VERIFICATION_FAILED");
    const { launcher, field, sent } = chat(page);
    await launcher.click();
    await field.fill("Hello");
    await field.press("Enter");
    await expect(sent.locator(".failure")).toBeVisible();
    const layout = await sent.evaluate((row) => {
      const textRect = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect();
      };
      const failure = textRect(row.querySelector(".failure")!);
      const actions = [...row.querySelectorAll(".meta .text-button")].map((el) => textRect(el));
      return { failure, actions };
    });
    expect(layout.actions.length).toBeGreaterThanOrEqual(2);
    for (const action of layout.actions) {
      expect(action.top).toBeGreaterThan(layout.failure.bottom - 1);
    }
    expect(Math.abs(layout.actions[0]!.top - layout.actions[1]!.top)).toBeLessThanOrEqual(2);
    expect(Math.abs(layout.actions[0]!.left - layout.failure.left)).toBeLessThanOrEqual(1.5);
  });
}
