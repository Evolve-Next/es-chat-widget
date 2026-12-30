import type { Locator } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { chat, expectBox, visit } from "./harness.ts";

const boxes = async (...locators: Locator[]) => Promise.all(locators.map(async (l) => (await l.boundingBox())!));

const expectApart = async (a: Locator, b: Locator) => {
  await expect
    .poll(async () => {
      const [x, y] = await boxes(a, b);
      if (!x || !y) return "not visible";
      const apart = x.x + x.width <= y.x || y.x + y.width <= x.x || x.y + x.height <= y.y || y.y + y.height <= x.y;
      return apart ? "apart" : `overlap ${JSON.stringify([x, y])}`;
    })
    .toBe("apart");
};

for (const size of [
  { width: 1280, height: 800 },
  { width: 1024, height: 600 },
  { width: 390, height: 780 },
  { width: 320, height: 568 },
]) {
  test.describe(`${size.width}×${size.height}`, () => {
    test.use({ viewport: size });
    const isPhone = size.width <= 480;

    for (const whatsapp of ["right", "left"] as const) {
      for (const whatsappFirst of [true, false]) {
        test(`beside a WhatsApp widget at the ${whatsapp}, script ${whatsappFirst ? "after" : "before"} it`, async ({
          page,
        }) => {
          const { errors } = await visit(page, { whatsapp, whatsappFirst, whatsappNudge: true });
          const { launcher, dialog, close } = chat(page);
          const theirs = page.locator(".es-chat-iconButton");
          const theirBox = page.locator(".es-chat-box");
          const nudge = page.locator(".es-notification-bubble");

          // Both closed, first with the nudge, then without
          await expect(nudge).toBeVisible();
          await expectApart(launcher, theirs);
          await expectApart(launcher, nudge);
          await nudge.getByRole("button").click();
          await expect(nudge).toBeHidden();
          await expectApart(launcher, theirs);

          // Theirs open: ours steps aside, or stays clear
          await theirs.click();
          await expect(theirBox).toHaveClass(/es-show/);
          if (whatsapp === "right" || isPhone) await expect(launcher).toBeHidden();
          else await expectApart(launcher, theirBox);
          await page.locator(".es-chat-dismiss").click();
          await expect(launcher).toBeVisible();

          // Ours open: theirs stays in reach, except behind a chat that fills a phone
          await launcher.click();
          await expect(dialog).toBeVisible();
          if (isPhone) {
            await expectBox(dialog, { x: 0, y: 0, ...size });
          } else {
            await expectApart(dialog, theirs);
            const [box] = await boxes(dialog);
            expect(box!.y).toBeGreaterThanOrEqual(0);
            await theirs.click();
            await expect(theirBox).toHaveClass(/es-show/);
            if (whatsapp === "right") await expect(dialog).toBeHidden();
            else await expectApart(dialog, theirBox);
            await page.locator(".es-chat-dismiss").click();
          }
          if (await dialog.isVisible()) await close.click();
          await expect(launcher).toBeVisible();
          await expectApart(launcher, theirs);
          expect(errors).toEqual([]);
        });
      }
    }
  });
}

test("layout shift beside a WhatsApp widget stays negligible", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium measures it");
  await visit(page, { whatsapp: "right", whatsappNudge: true, whatsappFirst: false });
  await expect(chat(page).launcher).toBeVisible();
  await page.waitForTimeout(1500);
  const shift = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        setTimeout(() => resolve(0), 500);
        new PerformanceObserver((list) =>
          resolve(list.getEntries().reduce((sum, entry) => sum + (entry as unknown as { value: number }).value, 0)),
        ).observe({ type: "layout-shift", buffered: true });
      }),
  );
  expect(shift).toBeLessThan(0.01);
});
