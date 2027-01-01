/** What the chat says by itself, for a screen reader, against the built files. */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { chat, focused, readAll, startChat, visit } from "./harness.ts";
import type { Network } from "./network.ts";

/** A chatflow that answers the first message at once. */
const answerAtOnce = ({ api }: Network, text: string) => {
  const handle = api.handle.bind(api);
  api.handle = (request) => {
    const answer = handle(request);
    if (request.method === "POST" && request.path.endsWith("/conversations")) api.say(api.lead, text);
    return answer;
  };
};
/** Records everything the chat says by itself: the lines go after five seconds. */
const listen = (page: Page) =>
  page.evaluate(() => {
    const heard: string[] = ((window as unknown as { heard: string[] }).heard = []);
    const observer = new MutationObserver((all) =>
      all.forEach(({ addedNodes }) => addedNodes.forEach((node) => heard.push(node.textContent!))),
    );
    // One in each dialog
    document
      .querySelector("es-webchat")!
      .shadowRoot!.querySelectorAll("[aria-live=polite]:not([role])")
      .forEach((region) => observer.observe(region, { childList: true }));
  });
const heard = (page: Page) => page.evaluate(() => (window as unknown as { heard: string[] }).heard);

test("the first answer, also when it is as fast as a chatflow", async ({ page }) => {
  const { network } = await visit(page);
  answerAtOnce(network, "Automatic answer");
  const { launcher, field, received, dialog } = chat(page);
  await launcher.click();
  await expect(dialog).toBeVisible();
  await listen(page);
  await field.fill("Hello");
  await field.press("Enter");
  await expect(received).toHaveText("Automatic answer");
  await page.waitForTimeout(500);
  expect(await heard(page)).toContain("Acme Support: Automatic answer");
});

test("'Connected again' only when it is", async ({ page }) => {
  const { network } = await visit(page);
  const { strip, close, launcher } = await startChat(page, network);
  network.goDown();
  await expect(strip).toHaveText("Reconnecting…", { timeout: 6000 });
  await close.click();
  await listen(page);
  await launcher.click();
  await page.waitForTimeout(1000);
  expect(await heard(page)).not.toContain("Connected again");
  network.isUp = true;
  await expect.poll(() => heard(page), { timeout: 20_000 }).toContain("Connected again");
});

test("that a chat has ended, and what to do about its text", async ({ page }) => {
  const { network } = await visit(page);
  const { field } = await startChat(page, network);
  await listen(page);
  network.api.lead.lastMessageAt -= 31 * 86_400_000;
  await field.fill("Is my order on its way?");
  await field.press("Enter");
  await expect
    .poll(() => heard(page))
    .toContain("Your previous chat has expired. Your message is not sent yet. Sending it starts a new chat.");
});

const withHistory = async (page: Page) => {
  const { network } = await visit(page);
  const { api } = network;
  const { launcher, received, host } = await startChat(page, network);
  for (let index = 1; index <= 40; index++) api.say(api.lead, `Message ${index}`);
  await expect(received).toHaveCount(40);
  await readAll(chat(page), network);
  await page.reload();
  await launcher.click();
  await expect(received).toHaveCount(30);
  await expect.poll(() => api.lead.sockets.size).toBe(1);
  await listen(page);
  return { network, received, host };
};

test("loading earlier messages by keyboard, and focus stays in the messages", async ({ page }) => {
  const { received, host } = await withHistory(page);
  await host.getByRole("button", { name: "Show earlier messages" }).focus();
  await page.keyboard.press("Enter");
  await expect(received).toHaveCount(40);
  await page.waitForTimeout(300);
  expect.soft(await heard(page), "heard").toEqual(["Loading earlier messages…", "Earlier messages loaded"]);
  expect.soft(await focused(page), "focus").toBe("Conversation");
});

test("that earlier messages could not be loaded, which also shows, and the next try brings them", async ({ page }) => {
  const { network, received, host } = await withHistory(page);
  const before = await host.locator(".conversation").innerText();
  network.lose("request", "GET /messages", 1);
  await host.getByRole("button", { name: "Show earlier messages" }).evaluate((button: HTMLElement) => button.click());
  await page.waitForTimeout(700);
  expect(await host.locator(".conversation").innerText()).not.toBe(before);
  expect(await heard(page)).toContain("Earlier messages could not be loaded. Try again");
  // Without scrolling there, which would load them by itself
  const again = host.getByRole("button", { name: "Earlier messages could not be loaded. Try again" });
  await again.evaluate((button: HTMLElement) => button.click());
  await expect(received).toHaveCount(40);
});
