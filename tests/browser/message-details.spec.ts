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
  await page.context().setOffline(true);
  await field.fill("Another");
  await page.clock.pauseAt(new Date(Date.now() + 3000));
  await field.press("Enter");
  const pending = sent.last().locator(".status");
  await expect(pending).toHaveText("Sending…");
  await expect(pending).toHaveClass(/sr-only/);
  await page.clock.runFor(1001);
  await expect(pending).not.toHaveClass(/sr-only/);
  await expect(sent.first().locator(".status")).toHaveText("Sent");
  await expect(sent.first().locator(".status")).toHaveCSS("clip-path", "inset(50%)");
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
