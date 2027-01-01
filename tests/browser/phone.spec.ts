import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { chat, expectBox, focused, visit } from "./harness.ts";

const SIZE = { width: 390, height: 780 };
test.use({ viewport: SIZE, hasTouch: true });

test("fills the screen and keeps focus inside", async ({ page }) => {
  await visit(page);
  const { launcher, dialog, field, send } = chat(page);
  await launcher.tap();
  await expectBox(dialog, { x: 0, y: 0, ...SIZE });
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  // Not the message field: it would bring up the keyboard over the welcome and the starters
  await expect(dialog).toBeFocused();

  await field.tap();
  await expect(field).toBeFocused();
  await field.fill("Hi");
  await send.focus();
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Privacy Policy (opens in a new tab)");
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Close chat");
  await page.keyboard.press("Shift+Tab");
  expect(await focused(page)).toBe("Privacy Policy (opens in a new tab)");
  await dialog.focus();
  await page.keyboard.press("Shift+Tab");
  expect(await focused(page)).toBe("Privacy Policy (opens in a new tab)");

  await page.keyboard.press("Escape");
  await expect(launcher).toBeFocused();
});

test("has touch targets of 44 px and a field that does not make iOS zoom in", async ({ page }) => {
  await visit(page);
  const { launcher, field, send, close, menuButton, starters } = chat(page);
  await launcher.tap();
  await expect(field).toHaveCSS("font-size", "16px");
  for (const target of [send, close, menuButton, ...(await starters.all())]) {
    const { width, height } = (await target.boundingBox())!;
    // Rounded: while the chat slides in, 44 can read as 43.999996
    expect(Math.round(Math.min(width, height) * 100) / 100).toBeGreaterThanOrEqual(44);
  }
});

test("shrinks to the space that the on-screen keyboard leaves", async ({ page }) => {
  // Playwright has no on-screen keyboard: report a visual viewport as iOS and Android do when theirs opens
  await page.addInitScript(() => {
    const view = { height: window.visualViewport!.height, offsetTop: 0, scale: 1 };
    for (const name of ["height", "offsetTop", "scale"] as const) {
      Object.defineProperty(window.visualViewport, name, { get: () => view[name] });
    }
    Object.assign(window, {
      setView(next: Partial<typeof view>) {
        Object.assign(view, next);
        window.visualViewport!.dispatchEvent(new Event("resize"));
      },
    });
  });
  await visit(page, { settings: "long-text" });
  const setView = (view: object) =>
    page.evaluate((next) => (window as unknown as { setView(view: object): void }).setView(next), view);
  const { launcher, dialog, field, close } = chat(page);
  await launcher.tap();
  // Not a tap: Playwright aims taps by the visual viewport, which this test fakes
  await field.focus();
  await setView({ height: 440, offsetTop: 60 });
  await expectBox(dialog, { x: 0, y: 60, width: 390, height: 440 });
  for (const part of [field, close]) {
    const { y, height } = (await part.boundingBox())!;
    expect(y).toBeGreaterThanOrEqual(60);
    expect(y + height).toBeLessThanOrEqual(500);
  }

  // Pinch zoom also shrinks the visual viewport; the chat must not follow that
  await setView({ height: 300, offsetTop: 0, scale: 2 });
  await expectBox(dialog, { x: 0, y: 0, ...SIZE });
  await setView({ height: SIZE.height, offsetTop: 0, scale: 1 });
  await expectBox(dialog, { x: 0, y: 0, ...SIZE });
});

for (const [size, settings] of [
  [{ width: 780, height: 360 }, "long-text"],
  [{ width: 320, height: 256 }, "long-text"],
  [{ width: 320, height: 568 }, "unicode_at_limit"],
] as const) {
  test(`${settings}: everything stays in reach at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await visit(page, { settings });
    const { launcher, dialog, field, starters } = chat(page);
    await launcher.tap();
    await expectBox(dialog, { x: 0, y: 0, ...size });
    await starters.last().scrollIntoViewIfNeeded();
    await expect(starters.last()).toBeInViewport();
    await expect(field).toBeInViewport();
    const overflow = await dialog.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBe(0);
    for (const starter of await starters.all()) {
      const cut = await starter.evaluate((element) => element.scrollWidth - element.clientWidth);
      expect(cut).toBeLessThanOrEqual(0);
    }
  });
}

test.describe("swiping", () => {
  test.use({ isMobile: true });
  test.skip(({ browserName }) => browserName !== "chromium", "real touch scrolling needs CDP");

  const swipeUp = async (page: Page, x: number, y: number) => {
    const cdp = await page.context().newCDPSession(page);
    const send = (type: "touchStart" | "touchMove" | "touchEnd", at?: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at === undefined ? [] : [{ x, y: at }] });
    await send("touchStart", y);
    for (let step = 1; step <= 15; step++) {
      await send("touchMove", Math.max(1, y - step * 20));
      await page.waitForTimeout(16);
    }
    await send("touchEnd");
    await page.waitForTimeout(400);
    return page.evaluate(() => scrollY);
  };
  const tall = { css: "main{padding-bottom:3000px}" };

  test("control: a swipe scrolls the page while the chat is closed", async ({ page }) => {
    await visit(page, { settings: "minimal", html: tall });
    await expect(chat(page).launcher).toBeVisible();
    expect(await swipeUp(page, 195, 500)).toBeGreaterThan(100);
  });
  for (const part of [".conversation", ".header", ".composer", ".foot"]) {
    test(`a swipe on ${part} does not scroll the page behind the full-screen chat`, async ({ page }) => {
      await visit(page, { settings: "minimal", html: tall });
      await chat(page).launcher.tap();
      await expect(chat(page).dialog).toBeVisible();
      await page.waitForTimeout(400);
      const box = (await chat(page).host.locator(part).boundingBox())!;
      expect(await swipeUp(page, Math.round(box.x + 5), Math.round(box.y + box.height / 2))).toBe(0);
    });
  }
});

test("closing gives the page back where it was, also when the keyboard moved it", async ({ page }) => {
  await visit(page, { html: { css: "body{min-height:4000px}html{scroll-behavior:smooth}" } });
  const { launcher, field, close, dialog } = chat(page);
  await page.evaluate(() => scrollTo({ top: 700, behavior: "instant" }));
  await launcher.click();
  await field.click();
  // What an iPhone does to bring the field above the keyboard
  await page.evaluate(() => scrollTo({ top: 1212, behavior: "instant" }));
  await close.click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => scrollY)).toBe(700);
});

test("around the chat its own ground is painted, not the page", async ({ page }) => {
  await visit(page);
  const { launcher, dialog } = chat(page);
  await launcher.click();
  await expect(dialog).toBeVisible();
  const around = await dialog.evaluate((panel) => {
    const { position, top, bottom, backgroundColor } = getComputedStyle(panel, "::before");
    return {
      position,
      room: [top, bottom].map(parseFloat),
      same: backgroundColor === getComputedStyle(panel).backgroundColor,
    };
  });
  expect(around).toEqual({ position: "fixed", room: [-innerHalf(page), -innerHalf(page)], same: true });
});
const innerHalf = (page: Page) => page.viewportSize()!.height / 2;
