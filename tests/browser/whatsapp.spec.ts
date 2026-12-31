import type { Locator } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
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

          // Ours open: full height column covers the button on the same side, stays apart from the opposite side
          await launcher.click();
          await expect(dialog).toBeVisible();
          const raiseWhileOpen = await page.evaluate(() =>
            (
              document.querySelector("es-webchat")!.shadowRoot!.querySelector(".frame") as HTMLElement
            ).style.getPropertyValue("--raise"),
          );
          expect(raiseWhileOpen).toBe("0px");
          if (isPhone) {
            await expectBox(dialog, { x: 0, y: 0, ...size });
          } else {
            const [box] = await boxes(dialog);
            expect(box!.y).toBe(0);
            expect(box!.height).toBe(size.height);
            if (whatsapp === "left") {
              await expectApart(dialog, theirs);
              await theirs.click();
              await expect(theirBox).toHaveClass(/es-show/);
              await expectApart(dialog, theirBox);
              await page.locator(".es-chat-dismiss").click();
            } else {
              // If the WhatsApp chat box opens while our chat is open on the same side, ours still steps aside
              await theirs.evaluate((element) => (element as HTMLElement).click());
              await expect(theirBox).toHaveClass(/es-show/);
              await expect(dialog).toBeHidden();
              await page.locator(".es-chat-dismiss").click();
            }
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

test("still avoids the WhatsApp widget after swaps", async ({ page }) => {
  await visit(page, { whatsapp: "right" });
  const raise = () =>
    page.evaluate(() =>
      (document.querySelector("es-webchat")!.shadowRoot!.querySelector(".frame") as HTMLElement).style.getPropertyValue(
        "--raise",
      ),
    );
  await expect(page.locator(".es-chat-iconButton")).toBeVisible();
  await expect.poll(raise).not.toBe("0px");
  const normal = await raise();
  await page.evaluate(() => {
    const next = document.createElement("body");
    next.innerHTML = "<main>no widget</main>";
    Object.assign(window, { oldBody: document.body });
    document.body.replaceWith(next);
  });
  await expect.poll(raise).toBe("0px");
  await page.evaluate(() => document.body.replaceWith((window as unknown as { oldBody: Node }).oldBody));
  await expect.poll(raise).toBe(normal);
  await page.evaluate(() => {
    const widget = document.querySelector(".es-chat-container")!;
    document.body.innerHTML = "<main>again</main>";
    document.body.append(widget);
  });
  await expect.poll(raise).toBe(normal);
  await page.locator(".es-chat-iconButton").click();
  await expect(chat(page).launcher).toBeHidden();
  await expect(chat(page).host).toHaveCount(1);
});

for (const side of ["right", "left"] as const) {
  test(`raised by the WhatsApp widget on the ${side}: flush at the side, both inner corners round`, async ({
    page,
  }) => {
    const settings = {
      ...wireFixtures.default,
      appearance: { ...wireFixtures.default.appearance, position: side },
    };
    const { errors } = await visit(page, { settings, whatsapp: side });
    const { launcher } = chat(page);
    const theirs = page.locator(".es-chat-iconButton");
    await expect(launcher).toBeVisible();
    await expect(theirs).toBeVisible();
    await expectApart(launcher, theirs);

    const box = (await launcher.boundingBox())!;
    if (side === "right") expect(box.x + box.width).toBeCloseTo(1280, 0);
    else expect(box.x).toBeCloseTo(0, 0);
    expect(box.y + box.height).toBeLessThan(800);

    // The corners change with a short movement: this waits for its end
    await expect(launcher).toHaveCSS("border-radius", side === "right" ? "24px 0px 0px 24px" : "0px 24px 24px 0px");
    expect(errors).toEqual([]);
  });
}

test("steps aside for the WhatsApp chat box at the 460 px column width", async ({ page }) => {
  // WhatsApp on left spans [20, 390]; Web chat at 460 px flush on right spans [width - 460, width]
  await page.setViewportSize({ width: 820, height: 800 });
  const { errors } = await visit(page, { whatsapp: "left" });
  const { launcher, dialog } = chat(page);
  const theirs = page.locator(".es-chat-iconButton");
  const theirBox = page.locator(".es-chat-box");
  await expect(launcher).toBeVisible();

  await theirs.click();
  await expect(theirBox).toHaveClass(/es-show/);
  await expect(launcher).toBeHidden();
  await page.locator(".es-chat-dismiss").click();
  await expect(launcher).toBeVisible();

  // Open chat also steps aside at 820 px
  await launcher.click();
  await expect(dialog).toBeVisible();
  await theirs.click();
  await expect(theirBox).toHaveClass(/es-show/);
  await expect(dialog).toBeHidden();
  await page.locator(".es-chat-dismiss").click();

  // At 860 px ([400, 860] vs [20, 390]) they clear each other
  await page.setViewportSize({ width: 860, height: 800 });
  await expect(launcher).toBeVisible();
  await theirs.click();
  await expect(theirBox).toHaveClass(/es-show/);
  await expect(launcher).toBeVisible();
  expect(errors).toEqual([]);
});
