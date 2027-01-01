/** The bot check on a page that uses Turnstile itself. The stand-in registers itself as Cloudflare's script does. */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import type { Visit } from "./harness.ts";
import { chat, newNetwork, visit } from "./harness.ts";

const ADDRESS = "https://challenges.cloudflare.com/turnstile/v0/api.js";
const script = (name: string, isDrawing: boolean) => `(() => {
  if ("turnstile" in window) return console.warn("Turnstile already has been loaded");
  window.turnstile = { name: ${JSON.stringify(name)}, remove() {}, render(element, options) {
    setTimeout(() => options.callback("0.${name}"), 200);
    return "1";
  } };
  if (${isDrawing}) for (const box of document.querySelectorAll(".cf-turnstile")) box.textContent = "drawn";
})();`;

/** Cloudflare for both: for us with `render=explicit`, for the page without. */
const serve = async (page: Page, { network }: Pick<Visit, "network">, before = Promise.resolve()) => {
  network.api.business.needsVerification = true;
  for (const proof of ["0.ours", "0.theirs"]) network.api.proofs.add(proof);
  await page.route(`${ADDRESS}**`, async (route) => {
    const isOurs = route.request().url().includes("render=explicit");
    if (isOurs) await before;
    await route.fulfill({ contentType: "text/javascript", body: script(isOurs ? "ours" : "theirs", !isOurs) });
  });
};
const addTheirs = (page: Page) =>
  page.evaluate(
    (src) =>
      new Promise<void>((resolve) => {
        const box = document.createElement("div");
        box.className = "cf-turnstile";
        const script = document.createElement("script");
        script.src = src;
        script.onload = () => resolve();
        document.body.append(box, script);
      }),
    ADDRESS,
  );
const nameOf = (page: Page) =>
  page.evaluate(() => (window.turnstile as unknown as { name: string } | undefined)?.name ?? null);
const box = (page: Page) => page.locator(".cf-turnstile");

const write = async (page: Page) => {
  const parts = chat(page);
  await parts.launcher.click();
  await parts.field.fill("Hello");
  await parts.field.press("Enter");
  return parts;
};

test("after our check nothing of it is on the page, and the page's own one loads and draws", async ({ page }) => {
  const visited = await visit(page);
  await serve(page, visited);
  const { sent } = await write(page);
  await expect(sent).toContainText("Sent");
  expect(await page.evaluate(() => "turnstile" in window)).toBe(false);
  await expect(page.locator(`script[src^="${ADDRESS}"]`)).toHaveCount(0);
  await addTheirs(page);
  await expect(box(page)).toHaveText("drawn");
  expect(visited.console.filter((line) => line.includes("already"))).toEqual([]);
  expect(visited.errors).toEqual([]);
});

test("the page's own one comes during our check: both work", async ({ page }) => {
  const visited = await visit(page);
  await serve(page, visited);
  await page.clock.install();
  const { sent } = await write(page);
  await expect(page.locator("body > div:empty")).toHaveCount(1);
  await addTheirs(page);
  await expect(box(page)).toHaveText("drawn");
  expect(await nameOf(page)).toBe("theirs");
  await page.clock.runFor(1000);
  await expect(sent).toContainText("Sent");
  expect(await nameOf(page)).toBe("theirs");
  expect(visited.errors).toEqual([]);
});

test("the page's own one comes while ours is on its way: it stays, and the check uses it", async ({ page }) => {
  let release = () => {};
  const visited = await visit(page);
  await serve(page, visited, new Promise<void>((resolve) => (release = resolve)));
  const { sent } = await write(page);
  await expect(page.locator(`script[src^="${ADDRESS}"]`)).toHaveCount(1);
  await addTheirs(page);
  expect(await nameOf(page)).toBe("theirs");
  release();
  await expect(sent).toContainText("Sent");
  await expect(box(page)).toHaveText("drawn");
  expect(await nameOf(page)).toBe("theirs");
});

for (const way of ["its tag is removed at once", "its tag is in a shadow root", "it is fetched and run"]) {
  test(`the page's own one comes while ours is on its way, ${way}: it stays`, async ({ page }) => {
    let release = () => {};
    const visited = await visit(page);
    await serve(page, visited, new Promise<void>((resolve) => (release = resolve)));
    const { sent } = await write(page);
    await expect(page.locator(`script[src^="${ADDRESS}"]`)).toHaveCount(1);
    await page.evaluate(
      ({ src, way, code }) => {
        if (way.includes("fetched")) return (0, eval)(code);
        const script = document.createElement("script");
        script.src = src;
        const box = document.createElement("div");
        document.body.append(box);
        (way.includes("shadow") ? box.attachShadow({ mode: "open" }) : document.head).append(script);
        if (way.includes("removed")) script.remove();
      },
      { src: ADDRESS, way, code: script("theirs", true) },
    );
    await expect.poll(() => nameOf(page)).toBe("theirs");
    // Nothing tells us of this one, so we look for it every few moments
    await page.waitForTimeout(100);
    release();
    await expect(sent).toContainText("Sent");
    expect(await nameOf(page)).toBe("theirs");
  });
}

test("the page has one already: ours is not asked for, and theirs stays", async ({ page }) => {
  const network = newNetwork();
  const visited = await visit(page, { network });
  await serve(page, visited);
  await addTheirs(page);
  visited.requests.length = 0;
  const { sent } = await write(page);
  await expect(sent).toContainText("Sent");
  expect(visited.requests.filter((url) => url.startsWith(ADDRESS))).toEqual([]);
  expect(await nameOf(page)).toBe("theirs");
});
