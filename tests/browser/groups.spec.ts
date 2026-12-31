/** A long conversation lays out its rows in groups. */
import { expect, test } from "@playwright/test";

import { chat, readAll, startChat, visit } from "./harness.ts";

const pad = (index: number) => `Message ${String(index).padStart(3, "0")}`;
const long = (index: number) => pad(index) + (index % 7 ? "" : " and more words ".repeat(12));

for (const [name, viewport, attributes] of [
  ["as usual", { width: 1280, height: 800 }, ""],
  ["at 200% zoom", { width: 640, height: 400 }, ""],
  ["right to left", { width: 1280, height: 800 }, 'dir="rtl"'],
] as const) {
  test(`groups, ${name}: even gaps, one order, no jump, and old choices close`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { network, errors } = await visit(page, { html: { attributes } });
    const { api } = network;
    const { launcher, received, message, host } = await startChat(page, network);
    const prompt = api.say(api.lead, {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "Choose a plan" },
        action: { buttons: [{ type: "reply", reply: { id: "opt_plan1", title: "Pro" } }] },
      },
    });
    for (let index = 1; index <= 130; index++) api.say(api.lead, long(index));
    await expect(received).toHaveCount(131);
    await readAll(chat(page), network);
    await page.reload();
    await launcher.click();
    await expect(received).toHaveCount(30);
    await page.waitForTimeout(500);
    const view = host.locator(".conversation");

    // The first row in view and its place, before and after each older page and each new message
    const place = () =>
      view.evaluate((element) => {
        const { top } = element.getBoundingClientRect();
        const row = [...element.querySelectorAll(".message")].find((one) => one.getBoundingClientRect().top >= top)!;
        return { text: row.textContent!, top: row.getBoundingClientRect().top };
      });
    const topOf = (text: string) =>
      view.evaluate(
        (element, wanted) =>
          [...element.querySelectorAll(".message")].find((one) => one.textContent === wanted)!.getBoundingClientRect()
            .top,
        text,
      );
    for (const count of [60, 90, 120]) {
      await view.evaluate((element) => (element.scrollTop = 190));
      const before = await place();
      await expect.poll(() => received.count()).toBeGreaterThanOrEqual(count);
      await page.waitForTimeout(100);
      expect(Math.abs((await topOf(before.text)) - before.top)).toBeLessThanOrEqual(1);
      const again = await place();
      api.say(api.lead, long(count * 100 + 7));
      await page.waitForTimeout(200);
      expect(Math.abs((await topOf(again.text)) - again.top)).toBeLessThanOrEqual(1);
    }
    await view.evaluate((element) => (element.scrollTop = 100));
    await expect(message).toHaveCount(135);

    const look = () =>
      host.locator(".log > .messages").evaluate((list) => {
        const rows = [...list.querySelectorAll(".message")];
        const boxes = rows.map((row) => row.getBoundingClientRect());
        return {
          texts: rows.map((row) => row.querySelector(".bubble")!.textContent!),
          gaps: [...new Set(boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index]!.bottom)))],
          widths: [...new Set(boxes.map(({ width }) => Math.round(width)))],
          sizes: [...list.children].map((group) => group.childElementCount),
        };
      });
    const { texts, gaps, widths, sizes } = await look();
    expect(gaps).toEqual([10]);
    expect(widths).toHaveLength(1);
    expect(sizes.length).toBeGreaterThan(2);
    const extra = [60, 90, 120].map((count) => long(count * 100 + 7));
    expect(texts.slice(2)).toEqual([...Array.from({ length: 130 }, (_, index) => long(index + 1)), ...extra]);

    // Another tab answers the old question, in the first group
    const other = { client_message_id: "cmsg_other_0000000000001", type: "interactive", reply_to: prompt.id };
    const before = await place();
    const answer = api.handle({
      method: "POST",
      path: "/api/v1/webchat/messages",
      origin: "https://shop.example.com",
      headers: {
        "x-widget-key": api.business.keys[0]!,
        authorization: `Bearer ${api.lead.secret}`,
        "content-type": "application/json",
      },
      body: { ...other, interactive: { type: "button_reply", button_reply: { id: "opt_plan1" } } },
    });
    expect(answer.status).toBe(201);
    await expect(message).toHaveCount(136);
    expect(Math.abs((await topOf(before.text)) - before.top)).toBeLessThanOrEqual(1);
    expect(api.violations).toEqual([]);
    expect(errors).toEqual([]);
  });
}
