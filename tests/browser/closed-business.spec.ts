/**
 * Web chat takes no new conversation and has no "Continue on WhatsApp" link (ADR 0002): a Visitor without a conversation
 * gets the WhatsApp widget back, and never both buttons.
 */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { fixtures as whatsappFixtures } from "../../src/dev/fixtures.ts";
import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import type { PageOptions } from "./harness.ts";
import { API, CDN, chat, newNetwork, startChat, visit } from "./harness.ts";

const NO_LINK = { ...wireFixtures.default, whatsapp: { enabled: false, url: null } };
const AVAILABILITY = `${API}/api/v1/webchat/availability`;
const theirs = (page: Page) => page.locator(".es-chat-iconButton");

/** Records every moment at which both buttons, or neither after the first one, can be seen. */
const watchButtons = (page: Page) =>
  page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    const isShown = (element?: Element | null) => Boolean(element?.getClientRects().length);
    const look = () => {
      const ours = isShown(document.querySelector("es-webchat")?.shadowRoot?.querySelector(".launcher"));
      const now = `${ours ? "ours" : ""}${isShown(document.querySelector(".es-chat-iconButton")) ? "theirs" : ""}`;
      if (now !== (seen.at(-1) ?? "")) seen.push(now);
      requestAnimationFrame(look);
    };
    look();
  });
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: string[] }).seen);

const closed = () => {
  const network = newNetwork();
  network.api.business.isAvailable = false;
  return network;
};

for (const whatsappFirst of [true, false]) {
  test(`closed when the page loads, WhatsApp script ${whatsappFirst ? "first" : "last"}: only the WhatsApp widget shows, and it works`, async ({
    page,
  }) => {
    await watchButtons(page);
    const { errors, requests } = await visit(page, {
      network: closed(),
      settings: NO_LINK,
      whatsapp: "right",
      whatsappFirst,
    });
    await expect(theirs(page)).toBeVisible();
    await expect.poll(() => requests.filter((url) => url === AVAILABILITY)).toHaveLength(1);
    await page.waitForTimeout(500);
    expect(await seen(page)).toEqual(["theirs"]);
    await expect(chat(page).launcher).toHaveCount(0);
    await theirs(page).click();
    await expect(page.locator(".es-chat-box")).toHaveClass(/es-show/);
    expect(errors).toEqual([]);
  });
}

test("closed, and the WhatsApp widget comes long after our button: it takes the place", async ({ page }) => {
  await watchButtons(page);
  const { errors } = await visit(page, { network: closed(), settings: NO_LINK });
  const { launcher, host } = chat(page);
  await expect(launcher).toBeVisible();
  await page.evaluate((src) => {
    const script = document.createElement("script");
    script.src = src;
    document.body.append(script);
  }, `${CDN.easysocial}/es.chat.min.js?t=default`);
  await expect(theirs(page)).toBeVisible();
  await expect(host).toHaveCount(0);
  expect(await seen(page)).not.toContain("ourstheirs");
  expect(errors).toEqual([]);
});

test("closes while the chat is open: nothing moves until the Visitor closes it, then WhatsApp is there with the focus", async ({
  page,
}) => {
  await watchButtons(page);
  const { network, errors } = await visit(page, { settings: NO_LINK, whatsapp: "right" });
  const { launcher, dialog, unavailable, close, host } = chat(page);
  await expect(launcher).toBeVisible();
  network.api.business.isAvailable = false;
  await launcher.click();
  await expect(unavailable).toBeVisible();
  // The page can change meanwhile
  await page.evaluate(() => document.body.append(document.createElement("aside")));
  await page.waitForTimeout(300);
  await expect(dialog).toBeVisible();
  await expect(theirs(page)).toBeHidden();
  await close.click();
  await expect(theirs(page)).toBeVisible();
  await expect(theirs(page)).toBeFocused();
  await expect(host).toHaveCount(0);
  expect(await seen(page)).not.toContain("ourstheirs");
  expect(errors).toEqual([]);

  await page.reload();
  await expect(theirs(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(launcher).toHaveCount(0);
});

test("a first message that was refused is no conversation: WhatsApp is back after closing, and on the next page", async ({
  page,
}) => {
  const { network } = await visit(page, { settings: NO_LINK, whatsapp: "right" });
  const { launcher, field, unavailable, close } = chat(page);
  await launcher.click();
  await expect.poll(() => network.api.count("GET /availability")).toBe(2);
  network.api.business.isAvailable = false;
  await field.fill("Anybody there?");
  await field.press("Enter");
  await expect(unavailable).toBeVisible();
  await close.click();
  await expect(theirs(page)).toBeVisible();
  await page.reload();
  await expect(theirs(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(launcher).toHaveCount(0);
});

test("open again before the Visitor closes the chat: our button stays", async ({ page }) => {
  const { network } = await visit(page, { settings: NO_LINK, whatsapp: "right" });
  const { launcher, unavailable, close, host } = chat(page);
  await expect(launcher).toBeVisible();
  network.api.business.isAvailable = false;
  await launcher.click();
  await expect(unavailable).toBeVisible();
  network.api.business.isAvailable = true;
  await host.getByRole("button", { name: "Try again" }).click();
  await expect(unavailable).toBeHidden();
  await close.click();
  await expect(launcher).toBeVisible();
  await page.evaluate(() => document.body.append(document.createElement("aside")));
  await page.waitForTimeout(300);
  await expect(launcher).toBeVisible();
  await expect(theirs(page)).toBeHidden();
});

test("a Visitor with a conversation keeps Web chat", async ({ page }) => {
  const { network } = await visit(page, { settings: NO_LINK, whatsapp: "right" });
  const { launcher, close, unavailable } = await startChat(page, network);
  network.api.business.isAvailable = false;
  await close.click();
  await page.reload();
  await expect(launcher).toBeVisible();
  await launcher.click();
  await expect(unavailable).toBeVisible();
  await close.click();
  await expect(launcher).toBeVisible();
  await expect(theirs(page)).toBeHidden();
});

test("a start whose answer got lost may be a conversation: Web chat stays", async ({ page }) => {
  const { network } = await visit(page, { settings: NO_LINK, whatsapp: "right" });
  const { launcher, field, sent } = chat(page);
  await launcher.click();
  network.lose("response", "POST /conversations", 50);
  await field.fill("Hello");
  await field.press("Enter");
  await expect.poll(() => network.api.leads.length).toBe(1);
  network.api.business.isAvailable = false;
  await page.reload();
  await expect(launcher).toBeVisible();
  await expect(theirs(page)).toBeHidden();
  await launcher.click();
  await expect(sent).toContainText("Hello");
});

test("a start whose answer got lost, then closed: Web chat stays after the Visitor closes the chat", async ({
  page,
}) => {
  const { network } = await visit(page, { settings: NO_LINK, whatsapp: "right" });
  const { launcher, field, close, unavailable } = chat(page);
  await launcher.click();
  network.lose("response", "POST /conversations", 50);
  await field.fill("Hello");
  await field.press("Enter");
  await expect.poll(() => network.api.leads.length).toBe(1);
  network.api.business.isAvailable = false;
  await close.click();
  await launcher.click();
  await expect(unavailable).toBeVisible();
  await close.click();
  await page.waitForTimeout(500);
  await expect(launcher).toBeVisible();
  await expect(theirs(page)).toBeHidden();
});

test("a start that is slow, then closed: Web chat stays, and the conversation goes on", async ({ page }) => {
  const { network } = await visit(page, { settings: NO_LINK, whatsapp: "right" });
  const { launcher, field, close, unavailable, sent } = chat(page);
  let release = () => {};
  const wait = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/webchat/conversations", async (route) => {
    if (route.request().method() === "POST") await wait;
    await route.fallback();
  });
  await launcher.click();
  await field.fill("Hello");
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await close.click();
  network.api.business.isAvailable = false;
  await launcher.click();
  await expect(unavailable).toBeVisible();
  await close.click();
  await page.waitForTimeout(300);
  await expect(launcher).toBeVisible();
  network.api.business.isAvailable = true;
  release();
  await expect.poll(() => network.api.leads.length).toBe(1);
  await launcher.click();
  await expect(sent).toContainText("Hello");
});

test('a conversation starts while the question is on its way: a late "closed" changes nothing', async ({ page }) => {
  const network = newNetwork();
  await visit(page, { network, settings: NO_LINK });
  const { launcher, close } = chat(page);
  await expect(launcher).toBeVisible();
  let release = () => {};
  const wait = new Promise<void>((resolve) => (release = resolve));
  let asked = 0;
  // The first question is the one of the loader: its answer comes last, and says closed
  await page.route("**/webchat/availability", async (route) => {
    if (asked++) return route.fallback();
    await wait;
    network.api.business.isAvailable = false;
    await route.fallback();
  });
  await page.evaluate((src) => {
    const script = document.createElement("script");
    script.src = src;
    document.body.append(script);
  }, `${CDN.easysocial}/es.chat.min.js?t=default`);
  await expect.poll(() => asked).toBe(1);
  await startChat(page, network);
  const answer = page.waitForResponse("**/webchat/availability");
  release();
  await answer;
  await page.waitForTimeout(300);
  await close.click();
  await page.waitForTimeout(300);
  await expect(launcher).toBeVisible();
  await expect(theirs(page)).toBeHidden();
});

for (const [name, options, asks] of [
  ["with the link", { settings: wireFixtures.default, whatsapp: "right" }, 0],
  ["without a WhatsApp widget", { settings: NO_LINK }, 0],
] as [string, PageOptions, number][]) {
  test(`closed, ${name}: our button as ever, and no question before it is opened`, async ({ page }) => {
    const { requests } = await visit(page, { network: closed(), ...options });
    const { launcher, unavailable, close } = chat(page);
    await expect(launcher).toBeVisible();
    await page.waitForTimeout(300);
    expect(requests.filter((url) => url === AVAILABILITY)).toHaveLength(asks);
    await launcher.click();
    await expect(unavailable).toBeVisible();
    await close.click();
    await expect(launcher).toBeFocused();
    await expect(theirs(page).filter({ visible: true })).toHaveCount(0);
  });
}

test("the question gets no answer: Web chat as ever", async ({ page }) => {
  const network = newNetwork();
  network.lose("request", "GET /availability");
  const { errors } = await visit(page, { network, settings: NO_LINK, whatsapp: "right" });
  await expect(chat(page).launcher).toBeVisible();
  await expect(theirs(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test("closed, and the WhatsApp widget is switched off: our button comes, as there is nothing else", async ({
  page,
}) => {
  await visit(page, {
    network: closed(),
    settings: NO_LINK,
    whatsapp: "right",
    whatsappApi: (route) =>
      route.fulfill({
        status: 404,
        headers: { "access-control-allow-origin": "*" },
        json: { success: false, payload: { ...whatsappFixtures.default } },
      }),
  });
  await expect(chat(page).launcher).toBeVisible({ timeout: 10_000 });
  await expect(theirs(page)).toHaveCount(0);
});
