/** Movement and waiting (rules 7 movement, 8, 13; D11), with deterministic animation control (no lucky timing). */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import { chat, startChat, visit } from "./harness.ts";
import { PROMPTS } from "./samples.ts";

const WAITING_TEXT = "You can go on browsing. A number at the chat button tells you when there's an answer.";

const LONG_LIST = {
  type: "interactive",
  interactive: {
    type: "list",
    body: { text: "Choose a department" },
    action: {
      button: "Departments",
      sections: [
        {
          title: "Before you buy",
          rows: Array.from({ length: 5 }, (_, i) => ({
            id: `opt_pre_${i + 1}`,
            title: `Topic ${i + 1}`,
            description: `Details for topic ${i + 1}`,
          })),
        },
        {
          title: "After you buy",
          rows: Array.from({ length: 5 }, (_, i) => ({
            id: `opt_post_${i + 1}`,
            title: `Support ${i + 1}`,
            description: `Help with support ${i + 1}`,
          })),
        },
      ],
    },
  },
};

interface RecordedAnim {
  tag: string;
  cls: string;
  duration: number;
  delay: number;
  easing: string;
}

/** Instruments `Element.prototype.animate` inside the page so tests can pause, inspect and finish animations deterministically. */
const installAnimControl = (page: Page) =>
  page.addInitScript(() => {
    const orig = Element.prototype.animate;
    const ctrl = {
      pauseNew: false,
      anims: [] as Animation[],
      log: [] as RecordedAnim[],
      clearLog() {
        this.log.length = 0;
      },
      seekAll(ms: number) {
        for (const anim of this.anims) {
          if (anim.playState === "paused" || anim.playState === "running") anim.currentTime = ms;
        }
      },
      finishAll() {
        for (const anim of this.anims.splice(0)) {
          if (anim.playState === "paused" || anim.playState === "running") anim.finish();
        }
      },
    };
    Element.prototype.animate = function (frames, options) {
      const anim = orig.call(this, frames, options);
      const opts = typeof options === "number" ? { duration: options } : (options ?? {});
      ctrl.log.push({
        tag: this.tagName,
        cls: this.className,
        duration: Number(opts.duration ?? 0),
        delay: Number(opts.delay ?? 0),
        easing: String(opts.easing ?? ""),
      });
      ctrl.anims.push(anim);
      if (ctrl.pauseNew) anim.pause();
      return anim;
    };
    Object.assign(window, { __animCtrl: ctrl });
  });

const animControl = (page: Page) => ({
  pauseNew: (on: boolean) =>
    page.evaluate(
      (value) => ((window as unknown as { __animCtrl: { pauseNew: boolean } }).__animCtrl.pauseNew = value),
      on,
    ),
  clearLog: () =>
    page.evaluate(() => (window as unknown as { __animCtrl: { clearLog(): void } }).__animCtrl.clearLog()),
  seekAll: (ms: number) =>
    page.evaluate(
      (t) => (window as unknown as { __animCtrl: { seekAll(ms: number): void } }).__animCtrl.seekAll(t),
      ms,
    ),
  finishAll: () =>
    page.evaluate(() => (window as unknown as { __animCtrl: { finishAll(): void } }).__animCtrl.finishAll()),
  log: () => page.evaluate(() => [...(window as unknown as { __animCtrl: { log: RecordedAnim[] } }).__animCtrl.log]),
});

const runningAnimations = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector("es-webchat")?.shadowRoot;
    const all = [...document.getAnimations(), ...(root?.getAnimations() ?? [])];
    return all.filter((a) => a.playState === "running").length;
  });

const listenAnnouncer = (page: Page) =>
  page.evaluate(() => {
    const heard: string[] = ((window as unknown as { __heard: string[] }).__heard = []);
    const region = document.querySelector("es-webchat")!.shadowRoot!.querySelector(".panel > [aria-live=polite]")!;
    new MutationObserver((list) =>
      list.forEach(({ addedNodes }) => addedNodes.forEach((n) => n.textContent && heard.push(n.textContent))),
    ).observe(region, { childList: true });
  });
const heard = (page: Page) => page.evaluate(() => (window as unknown as { __heard: string[] }).__heard);

test("opening unfolds the page and brings in name, welcome, starters, composer and foot", async ({ page }) => {
  await installAnimControl(page);
  await visit(page);
  const ctrl = animControl(page);
  await ctrl.pauseNew(true);
  await chat(page).launcher.click();
  await expect(chat(page).dialog).toBeVisible();

  const log = await ctrl.log();
  expect(log.find((a) => a.cls.includes("panel"))).toMatchObject({
    duration: 420,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  });
  expect(log.find((a) => a.cls.includes("composer"))).toMatchObject({ duration: 260, delay: 140 });
  expect(log.find((a) => a.cls.includes("foot"))).toMatchObject({ duration: 260, delay: 140 });
  expect(log.find((a) => a.cls.includes("name"))).toMatchObject({ duration: 380, delay: 80 });
  expect(log.find((a) => a.cls.includes("welcome"))).toMatchObject({ duration: 380, delay: 110 });
  expect(log.filter((a) => a.cls.includes("starter")).map((a) => a.delay)).toEqual([140, 170, 200, 230]);
  await ctrl.finishAll();
});

test("sending flies words on the flight layer, gates arriving answers/cursor until landing, and announces immediately", async ({
  page,
}) => {
  await installAnimControl(page);
  const { network } = await visit(page);
  const { api } = network;
  const ctrl = animControl(page);
  const { field, send, sent, received, host } = await startChat(page, network);
  await listenAnnouncer(page);

  await ctrl.clearLog();
  await ctrl.pauseNew(true);
  await field.fill("When does it ship?");
  await send.click();

  // Mid-flight (paused): clone sits on aria-hidden flight layer, real heading is in DOM with opacity 0
  const flight = host.locator(".flight");
  await expect(flight).toHaveAttribute("aria-hidden", "true");
  await expect(flight).toHaveCSS("pointer-events", "none");
  await expect(flight.locator(".fly")).toHaveText("When does it ship?");
  await expect(sent.last().locator(".bubble")).toHaveText("When does it ship?");
  await expect(sent.last().locator(".bubble")).toHaveCSS("opacity", "0");

  // Both inner glide and flying heading share 340 ms and the same curve
  const flightLog = await ctrl.log();
  expect(flightLog.find((a) => a.cls.includes("fly"))).toMatchObject({
    duration: 340,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  });
  expect(flightLog.find((a) => a.cls.includes("inner"))).toMatchObject({
    duration: 340,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  });

  // Answer and typing cursor arrive while words are still in flight
  api.signal(api.lead, { event: "typing.changed", data: { typing: true } });
  const reply = api.say(api.lead, "Ships within 24 hours.");
  // Screen reader announcement does NOT wait for flight landing
  await expect.poll(() => heard(page)).toContain("Acme Support: Ships within 24 hours.");
  // Visual DOM waits until landing (answer and cursor are not drawn yet)
  await expect(received).toHaveCount(0);
  await expect(host.locator(".wait")).toBeHidden();

  // Landing reveals the real heading, removes the clone, draws the rising answer and marks it seen
  await ctrl.pauseNew(false);
  await ctrl.clearLog();
  await ctrl.finishAll();
  await expect(flight.locator("*")).toHaveCount(0);
  await expect(sent.last().locator(".bubble")).toHaveCSS("opacity", "1");
  await expect(received.last()).toHaveText("Ships within 24 hours.");
  await expect.poll(() => api.lead.receipts.visitor.read).toBe(reply.id);
  const riseLog = await ctrl.log();
  expect(riseLog.find((a) => a.cls.includes("bubble"))).toMatchObject({ duration: 260 });
});

test("choosing from a scrolled 10-row list closes other rows and headings on a clipped copy, and double tap sends once", async ({
  page,
}) => {
  await installAnimControl(page);
  const { network } = await visit(page);
  const { api } = network;
  const ctrl = animControl(page);
  const { received, sent, host } = await startChat(page, network);

  // Prompt arrives with staggered 40 ms choice rise
  await ctrl.clearLog();
  api.say(api.lead, LONG_LIST);
  await expect(received.locator(".choice")).toHaveCount(10);
  const riseDelays = (await ctrl.log()).filter((a) => a.cls.includes("choice")).map((a) => a.delay);
  expect(riseDelays.length).toBe(10);
  expect(riseDelays[1]! - riseDelays[0]!).toBe(40);

  // Scroll into the middle of the 10-row list so choices extend above/below the viewport
  const view = host.locator(".conversation");
  const seventh = received.getByRole("button", { name: /Support 2/ });
  await seventh.scrollIntoViewIfNeeded();
  // A scroll ends every movement, and the browser tells of it with the next frame. No finger taps before that
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));

  await ctrl.clearLog();
  await ctrl.pauseNew(true);
  await seventh.dblclick();

  // Real list is cleared immediately; copy closes on .flight clipped inside the conversation viewport
  await expect(received.locator(".choice")).toHaveCount(0);
  const closing = host.locator(".flight .closing");
  await expect(closing).toBeVisible();
  const viewBox = (await view.boundingBox())!;
  const closingBox = (await closing.boundingBox())!;
  expect(closingBox.y).toBeGreaterThanOrEqual(viewBox.y - 1);
  expect(closingBox.y + closingBox.height).toBeLessThanOrEqual(viewBox.y + viewBox.height + 1);
  expect(await closing.locator("[id]").count()).toBe(0);
  await expect(host.locator(".flight .fly")).toHaveText("Support 2");

  const log = await ctrl.log();
  expect(log.some((a) => a.cls.includes("choice") && a.duration === 100)).toBe(true);
  expect(log.some((a) => a.tag === "H3" && a.duration === 100)).toBe(true);
  expect(log.some((a) => a.cls.includes("fly") && a.duration === 340 && a.delay === 100)).toBe(true);

  await ctrl.pauseNew(false);
  await ctrl.finishAll();
  await expect(host.locator(".flight *")).toHaveCount(0);
  await expect(sent.last().locator(".bubble")).toHaveText("Support 2");
  expect(api.lead.messages.filter(({ sender, type }) => sender === "visitor" && type === "interactive")).toHaveLength(
    1,
  );
});

test("choosing from calendar and right-to-left choices flies and closes cleanly", async ({ page }) => {
  await installAnimControl(page);
  const { network } = await visit(page, { settings: "arabic", html: { attributes: 'dir="rtl"' } });
  const { api } = network;
  const ctrl = animControl(page);
  const { received, sent, host } = await startChat(page, network);

  api.say(api.lead, PROMPTS.date);
  await expect(received.locator("button.day")).toHaveCount(4);
  await ctrl.clearLog();
  await ctrl.pauseNew(true);
  await received.getByRole("button", { name: "8, Friday - 08/01/2027" }).click();
  await expect(host.locator(".flight .closing")).toBeVisible();
  await expect(host.locator(".flight .fly")).toHaveText("Friday - 08/01/2027");
  expect((await ctrl.log()).some((a) => a.tag === "TD" && a.duration === 100)).toBe(true);

  await ctrl.pauseNew(false);
  await ctrl.finishAll();
  await expect(host.locator(".flight *")).toHaveCount(0);
  await expect(sent.last().locator(".bubble")).toHaveText("Friday - 08/01/2027");
});

test("interruptions during flight (close, second send, scroll, resize, reset) end cleanly with nothing left behind", async ({
  page,
}) => {
  await installAnimControl(page);
  const { network } = await visit(page);
  const { api } = network;
  const ctrl = animControl(page);
  const { field, send, sent, close, launcher, received, host, menuButton, menu } = await startChat(page, network);

  // 1. Closing in the middle of flight
  await ctrl.pauseNew(true);
  await field.fill("Close mid-flight");
  await send.click();
  await expect(host.locator(".flight .fly")).toBeVisible();
  await close.click();
  await expect(host.locator(".flight *")).toHaveCount(0);
  expect(await runningAnimations(page)).toBe(0);
  await ctrl.pauseNew(false);
  await launcher.click();
  await expect(sent.last().locator(".bubble")).toHaveCSS("opacity", "1");

  // 2. Second send in the middle of flight
  await ctrl.pauseNew(true);
  await field.fill("First mid");
  await send.click();
  await expect(host.locator(".flight .fly")).toHaveText("First mid");
  await field.fill("Second mid");
  await send.click();
  await expect(sent.nth(-2).locator(".bubble")).toHaveCSS("opacity", "1");
  await expect(host.locator(".flight .fly")).toHaveText("Second mid");
  await ctrl.pauseNew(false);
  await ctrl.finishAll();
  await expect(host.locator(".flight *")).toHaveCount(0);

  // 3. User scroll in the middle of flight flushes any waiting answer
  for (let i = 1; i <= 12; i++) api.say(api.lead, `Filler ${i}`);
  await expect(received).toHaveCount(12);
  await ctrl.pauseNew(true);
  await field.fill("Scroll mid");
  await send.click();
  await expect(host.locator(".flight .fly")).toHaveText("Scroll mid");
  api.say(api.lead, "After scroll");
  await host.locator(".conversation").evaluate((el) => (el.scrollTop = 10));
  await expect(host.locator(".flight *")).toHaveCount(0);
  await expect(sent.last().locator(".bubble")).toHaveCSS("opacity", "1");
  await expect(received.last()).toHaveText("After scroll");
  await ctrl.pauseNew(false);

  // 4. Resize in the middle of flight
  await ctrl.pauseNew(true);
  await field.fill("Resize mid");
  await send.click();
  await expect(host.locator(".flight .fly")).toHaveText("Resize mid");
  await page.setViewportSize({ width: 1280, height: 620 });
  await expect(host.locator(".flight *")).toHaveCount(0);
  await expect(sent.last().locator(".bubble")).toHaveCSS("opacity", "1");
  await ctrl.pauseNew(false);

  // 5. New chat (reset) in the middle of flight
  await ctrl.pauseNew(true);
  await field.fill("Reset mid");
  await send.click();
  await expect(host.locator(".flight .fly")).toHaveText("Reset mid");
  await menuButton.click();
  await menu.getByRole("menuitem", { name: "Start new chat" }).click();
  await host.locator(".confirm .primary").click();
  await expect(host.locator(".flight *")).toHaveCount(0);
  await expect(sent).toHaveCount(0);
  await ctrl.pauseNew(false);
});

test("older messages, reload and first drawing do not move", async ({ page }) => {
  await installAnimControl(page);
  const { network } = await visit(page);
  const { api } = network;
  const ctrl = animControl(page);
  const { received, host, launcher } = await startChat(page, network);
  for (let i = 1; i <= 40; i++) api.say(api.lead, `History ${i}`);
  await expect(received).toHaveCount(40);

  await page.reload();
  await ctrl.clearLog();
  await launcher.click();
  await expect(received).toHaveCount(30);
  // Reload must not animate message bubbles
  expect((await ctrl.log()).filter((a) => a.cls.includes("bubble") || a.cls.includes("fly"))).toEqual([]);

  await ctrl.clearLog();
  await host.getByRole("button", { name: "Show earlier messages" }).evaluate((el: HTMLElement) => el.click());
  await expect(received).toHaveCount(40);
  expect((await ctrl.log()).filter((a) => a.cls.includes("bubble") || a.cls.includes("fly"))).toEqual([]);
});

test("reduced motion runs zero animations anywhere in the shadow root, and reacts live", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { network } = await visit(page);
  const { api } = network;
  const { launcher, field, send, received, host } = chat(page);
  await launcher.click();
  expect(await runningAnimations(page)).toBe(0);

  await field.fill("No motion");
  await send.click();
  expect(await runningAnimations(page)).toBe(0);
  await expect(host.locator(".flight *")).toHaveCount(0);
  await expect(chat(page).sent).toContainText("Sent");
  // Typing is told only to a chat that is connected
  await expect.poll(() => api.lead.sockets.size).toBe(1);

  api.signal(api.lead, { event: "typing.changed", data: { typing: true } });
  await expect(host.locator(".wait .stroke")).toBeVisible();
  expect(await runningAnimations(page)).toBe(0);

  api.say(api.lead, PROMPTS.buttons);
  await expect(received.locator(".choice")).toHaveCount(3);
  expect(await runningAnimations(page)).toBe(0);
  await received.getByRole("button", { name: "Pro" }).click();
  expect(await runningAnimations(page)).toBe(0);
  await expect(host.locator(".flight *")).toHaveCount(0);

  // Turning reduced motion off and back on takes effect immediately without reloading
  await page.emulateMedia({ reducedMotion: "no-preference" });
  api.signal(api.lead, { event: "typing.changed", data: { typing: true } });
  await expect.poll(() => runningAnimations(page)).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => runningAnimations(page)).toBe(0);
});

test("cursor look, waiting text after 6 s once per page load, and reload with unanswered message", async ({ page }) => {
  await page.clock.install();
  const { network } = await visit(page);
  const { api } = network;
  const { field, send, close, launcher, host } = await startChat(page, network);
  await listenAnnouncer(page);

  // Typing cursor: 3 px wide, 24 px high, accent colour
  api.signal(api.lead, { event: "typing.changed", data: { typing: true } });
  const stroke = host.locator(".wait .stroke");
  await expect(stroke).toBeVisible();
  const strokeLook = await stroke.evaluate((el) => {
    const s = getComputedStyle(el);
    return { w: s.width, h: s.height, bg: s.backgroundColor };
  });
  expect(strokeLook.w).toBe("3px");
  expect(strokeLook.h).toBe("24px");
  api.signal(api.lead, { event: "typing.changed", data: { typing: false } });

  // First wait > 6 s shows waiting text and announces once
  await page.clock.runFor(5500);
  await expect(host.locator(".later")).toBeHidden();
  await page.clock.runFor(1000);
  await expect(host.locator(".later")).toHaveText(WAITING_TEXT);
  expect((await heard(page)).filter((line) => line === WAITING_TEXT)).toHaveLength(1);

  // Answer clears it; second wait after close/reopen does not show it again
  api.say(api.lead, "Here is your answer.");
  await expect(host.locator(".later")).toBeHidden();
  await close.click();
  await launcher.click();
  await field.fill("Follow up");
  await send.click();
  await expect(chat(page).sent.last()).toContainText("Sent");
  await page.clock.runFor(8000);
  await expect(host.locator(".later")).toBeHidden();

  // After a page reload with that unanswered message, reopening starts a new first wait
  await page.reload();
  await launcher.click();
  await expect(chat(page).sent.last()).toContainText("Follow up");
  await page.clock.runFor(6500);
  await expect(host.locator(".later")).toHaveText(WAITING_TEXT);
});

test("starters, choices and calendar days use --heading colour; top fade clears pinned heading and turns off in forced colours", async ({
  page,
}) => {
  const settings = {
    ...wireFixtures.default,
    appearance: {
      ...wireFixtures.default.appearance,
      primary_color: "#2563EB",
      visitor_bubble_color: "#7C2D12",
    },
  };
  const { network } = await visit(page, { settings });
  const { api } = network;
  const { launcher, starters, received, sent, host } = chat(page);
  await launcher.click();

  const headingColour = await host
    .locator(".panel")
    .evaluate((panel) => getComputedStyle(panel).getPropertyValue("--heading").trim());
  const starterColour = await starters.first().evaluate((el) => getComputedStyle(el).color);
  // Compare rendered RGB values
  const headingRgb = await host.locator(".panel").evaluate((panel) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--heading)";
    panel.append(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  expect(headingColour).not.toBe("");
  expect(starterColour).toBe(headingRgb);

  await starters.first().click();
  await expect(sent).toContainText("Sent");
  // Non-fresh conversation has a 28 px top fade mask, and pinned heading sits completely below it
  const mask = await host.locator(".conversation").evaluate((el) => {
    const s = getComputedStyle(el);
    return s.maskImage || s.webkitMaskImage;
  });
  expect(mask).toContain("linear-gradient");
  expect(mask).toContain("28px");
  const viewTop = (await host.locator(".conversation").boundingBox())!.y;
  const headTop = (await sent.first().boundingBox())!.y;
  expect(headTop - viewTop).toBeGreaterThanOrEqual(28);

  // Choices and calendar days match --heading
  api.say(api.lead, PROMPTS.buttons);
  await expect(received.locator(".choice-title").first()).toHaveCSS("color", headingRgb);
  api.say(api.lead, PROMPTS.date);
  await expect(received.locator("button.day").first()).toHaveCSS("color", headingRgb);

  // Forced colours turns off the top fade mask
  await page.emulateMedia({ forcedColors: "active" });
  const forcedMask = await host.locator(".conversation").evaluate((el) => {
    const s = getComputedStyle(el);
    return s.maskImage || s.webkitMaskImage;
  });
  expect(forcedMask).toBe("none");
});

test("dark palette applies to the moving layer, and a team member name rises with their answer", async ({ page }) => {
  await installAnimControl(page);
  const darkSettings = {
    ...wireFixtures.default,
    appearance: { ...wireFixtures.default.appearance, color_scheme: "dark" as const },
  };
  const { network } = await visit(page, { settings: darkSettings });
  const { api } = network;
  const ctrl = animControl(page);
  const { received, sent, host } = await startChat(page, network);

  // Person's name above an incoming answer rises alongside the bubble
  await ctrl.clearLog();
  api.say(api.lead, { type: "text", text: { body: "Happy to help!" }, sender_name: "Maya" });
  await expect(host.locator(".person")).toHaveText("Maya");
  await expect(received.last()).toHaveText("Happy to help!");
  const personLog = await ctrl.log();
  expect(personLog.some((a) => a.cls.includes("person") && a.duration === 260)).toBe(true);
  expect(personLog.some((a) => a.cls.includes("bubble") && a.duration === 260)).toBe(true);

  // Choices and flying heading inherit the dark palette inside .flight
  api.say(api.lead, PROMPTS.buttons);
  await expect(received.last().locator(".choice")).toHaveCount(3);
  await ctrl.clearLog();
  await ctrl.pauseNew(true);
  // Not with `click`: while the choices still rise, Playwright scrolls them first, and a scroll ends every movement
  await received
    .last()
    .getByRole("button", { name: "Pro" })
    .evaluate((button: HTMLElement) => button.click());

  await expect(host.locator(".flight .fly")).toBeAttached();
  await expect(host.locator(".flight .closing .choice-title").first()).toBeAttached();
  const colors = await host.locator(".panel").evaluate((panel) => {
    const fly = panel.querySelector<HTMLElement>(".flight .fly")!;
    const closingTitle = panel.querySelector<HTMLElement>(".flight .closing .choice-title")!;
    const probe = document.createElement("span");
    probe.style.color = "var(--heading)";
    panel.append(probe);
    const heading = getComputedStyle(probe).color;
    probe.remove();
    return {
      scheme: getComputedStyle(panel).colorScheme,
      heading,
      flyColor: getComputedStyle(fly).color,
      closingColor: getComputedStyle(closingTitle).color,
    };
  });
  expect(colors.scheme).toBe("dark");
  expect(colors.flyColor).toBe(colors.heading);
  expect(colors.closingColor).toBe(colors.heading);

  await ctrl.pauseNew(false);
  await ctrl.finishAll();
  await expect(sent.last().locator(".bubble")).toHaveText("Pro");
});

test("choosing a day on the right side of the calendar keeps travelling words inside a phone page in LTR and RTL", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installAnimControl(page);
  for (const rtl of [false, true]) {
    const { network } = await visit(page, rtl ? { settings: "arabic", html: { attributes: 'dir="rtl"' } } : {});
    const { api } = network;
    const ctrl = animControl(page);
    const { received, host } = await startChat(page, network);
    api.say(api.lead, PROMPTS.date);
    await expect(received.locator("button.day")).toHaveCount(4);

    await ctrl.clearLog();
    await ctrl.pauseNew(true);
    // Day 15 is Friday (near the right edge of the 7-column calendar)
    await received.getByRole("button", { name: "15, Friday - 15/01/2027" }).click();
    // Seek to flight start (100 ms) where the travelling words become visible
    await ctrl.seekAll(100);
    const bounds = await host.locator(".panel").evaluate((panel) => {
      const p = panel.getBoundingClientRect();
      const fly = panel.querySelector<HTMLElement>(".flight .fly")!;
      const range = document.createRange();
      range.selectNodeContents(fly);
      const t = range.getBoundingClientRect();
      return { panelLeft: p.left, panelRight: p.right, textLeft: t.left, textRight: t.right };
    });
    expect(bounds.textLeft).toBeGreaterThanOrEqual(bounds.panelLeft - 1);
    expect(bounds.textRight).toBeLessThanOrEqual(bounds.panelRight + 1);
    await ctrl.pauseNew(false);
    await ctrl.finishAll();
  }
});

test("the longest dates stay inside a page of 320 px, on their way from the calendar and as a heading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await installAnimControl(page);
  const dates = [
    { id: "opt_date_sat", title: "Saturday - 25 Sep 2027", date: "2027-09-25" },
    { id: "opt_date_wed", title: "Wednesday - 29 Sep 2027", date: "2027-09-29" },
  ];
  for (const dir of ["ltr", "rtl"]) {
    const { network } = await visit(page, { html: { attributes: `dir="${dir}"` } });
    const { api } = network;
    const ctrl = animControl(page);
    const { received, sent, host } = await startChat(page, network);
    /** How far the words stand from the left and from the right edge of the page, at the nearest line. */
    const room = (selector: string) =>
      host.locator(selector).evaluate((words) => {
        const range = document.createRange();
        range.selectNodeContents(words);
        const lines = [...range.getClientRects()];
        return Math.min(...lines.map(({ left }) => left), ...lines.map(({ right }) => innerWidth - right));
      });
    for (const { title, date } of dates) {
      api.say(api.lead, {
        ...PROMPTS.date,
        interactive: { ...PROMPTS.date.interactive, action: { time_zone: "Asia/Kolkata", dates } },
      });
      await expect(received.last().locator("button.day")).toHaveCount(2);
      await ctrl.finishAll();
      await ctrl.pauseNew(true);
      await received
        .last()
        .getByRole("button", { name: `${Number(date.slice(-2))}, ${title}` })
        .click();
      for (const ms of [100, 180, 270, 360, 439]) {
        await ctrl.seekAll(ms);
        expect(await room(".flight .fly"), `${title} at ${ms} ms, ${dir}`).toBeGreaterThanOrEqual(0);
      }
      await ctrl.pauseNew(false);
      await ctrl.finishAll();
      await expect(sent.last().locator(".bubble")).toHaveText(title);
      await expect(host.locator(".flight .fly")).toHaveCount(0);
      expect(await room(".message.visitor:last-child .bubble"), `${title} as a heading, ${dir}`).toBeGreaterThan(15);
      expect(await host.locator(".conversation").evaluate((view) => view.scrollWidth - view.clientWidth)).toBe(0);
    }
  }
});

test("chosen words never overlap visible other choices, dates or starters at any step, and unchosen ones stay put", async ({
  page,
}) => {
  await installAnimControl(page);
  const checkNoOverlap = async (host: ReturnType<typeof chat>["host"], ctrl: ReturnType<typeof animControl>) => {
    const times = [0, 25, 50, 75, 99, 100, 120, 180, 270, 360, 440];
    const startRects = await host.locator(".panel").evaluate((panel) =>
      [...panel.querySelectorAll<HTMLElement>(".flight .closing :is(.choice, .starter, h3, td, .zone)")].map((el) => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y) };
      }),
    );
    for (const t of times) {
      await ctrl.seekAll(t);
      const check = await host.locator(".panel").evaluate((panel, initial) => {
        const fly = panel.querySelector<HTMLElement>(".flight .fly");
        const flyVisible = fly ? parseFloat(getComputedStyle(fly).opacity) > 0.01 : false;
        const flyRect = fly?.getBoundingClientRect();
        const items = [
          ...panel.querySelectorAll<HTMLElement>(".flight .closing :is(.choice, .starter, h3, td, .zone)"),
        ];
        const moved: number[] = [];
        const overlaps: string[] = [];
        items.forEach((el, idx) => {
          const style = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const init = initial[idx];
          if (init && (Math.abs(r.x - init.x) > 1 || Math.abs(r.y - init.y) > 1)) moved.push(idx);
          if (!flyVisible || !flyRect) return;
          if (parseFloat(style.opacity) <= 0.01) return;
          const hits =
            r.width > 0 &&
            r.height > 0 &&
            r.left < flyRect.right - 1 &&
            r.right > flyRect.left + 1 &&
            r.top < flyRect.bottom - 1 &&
            r.bottom > flyRect.top + 1;
          if (hits) overlaps.push(`${el.tagName}.${el.className}:${el.textContent?.slice(0, 15)}`);
        });
        return { moved, overlaps };
      }, startRects);
      expect(check.moved, `moved at ${t}ms`).toEqual([]);
      expect(check.overlaps, `overlap at ${t}ms`).toEqual([]);
    }
  };

  // 1. Starters (click 3rd starter so 1st and 2nd sit directly in its path)
  const { network } = await visit(page);
  const { api } = network;
  const ctrl = animControl(page);
  const { launcher, starters, received, host } = chat(page);
  await launcher.click();
  await expect(starters).toHaveCount(4);
  await ctrl.finishAll();
  await ctrl.clearLog();
  await ctrl.pauseNew(true);
  await starters.nth(2).click();
  await expect(host.locator(".flight .fly")).toHaveText("Talk to sales");
  await checkNoOverlap(host, ctrl);
  await ctrl.pauseNew(false);
  await ctrl.finishAll();

  // 2. Reply buttons (click 2nd button "Basic" with "Pro" above it)
  api.say(api.lead, PROMPTS.buttons);
  await expect(received.last().locator(".choice")).toHaveCount(3);
  await ctrl.finishAll();
  await ctrl.clearLog();
  await ctrl.pauseNew(true);
  await received.last().getByRole("button", { name: "Basic" }).click();
  await expect(host.locator(".flight .fly")).toHaveText("Basic");
  await checkNoOverlap(host, ctrl);
  await ctrl.pauseNew(false);
  await ctrl.finishAll();

  // 3. List (click 4th row across section heading)
  api.say(api.lead, PROMPTS.list);
  await expect(received.last().locator(".choice")).toHaveCount(4);
  await ctrl.finishAll();
  await ctrl.clearLog();
  await ctrl.pauseNew(true);
  await received
    .last()
    .getByRole("button", { name: /Returns/ })
    .click();
  await expect(host.locator(".flight .fly")).toHaveText("Returns");
  await checkNoOverlap(host, ctrl);
  await ctrl.pauseNew(false);
  await ctrl.finishAll();

  // 4. Calendar (click day 15 in week 2 with week 1 and adjacent days around it)
  api.say(api.lead, PROMPTS.date);
  await expect(received.last().locator("button.day")).toHaveCount(4);
  await ctrl.finishAll();
  await ctrl.clearLog();
  await ctrl.pauseNew(true);
  await received.last().getByRole("button", { name: "15, Friday - 15/01/2027" }).click();
  await expect(host.locator(".flight .fly")).toHaveText("Friday - 15/01/2027");
  await checkNoOverlap(host, ctrl);
  await ctrl.pauseNew(false);
  await ctrl.finishAll();
});

test("desktop opening brings in the page shadow during the unfold and removes the helper on landing", async ({
  page,
}) => {
  await installAnimControl(page);
  await visit(page);
  const ctrl = animControl(page);
  await ctrl.pauseNew(true);
  await chat(page).launcher.click();
  await expect(chat(page).dialog).toBeVisible();

  await ctrl.seekAll(180);
  const mid = await chat(page).host.evaluate((host) => {
    const shade = host.shadowRoot!.querySelector<HTMLElement>(".panel-shadow");
    if (!shade) return null;
    const s = getComputedStyle(shade);
    return { shadow: s.boxShadow, opacity: parseFloat(s.opacity), width: shade.getBoundingClientRect().width };
  });
  expect(mid).not.toBeNull();
  expect(mid!.shadow).not.toBe("none");
  expect(mid!.opacity).toBeGreaterThan(0.4);
  expect(mid!.width).toBeGreaterThan(100);

  await ctrl.pauseNew(false);
  await ctrl.finishAll();
  await expect(chat(page).host.locator(".panel-shadow")).toHaveCount(0);
});

test("nothing jumps at 0 ms before movement starts for starters, typed messages, buttons, list and calendar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installAnimControl(page);
  const { network } = await visit(page);
  const { api } = network;
  const ctrl = animControl(page);
  const { launcher, starters, field, send, received, sent, host } = chat(page);

  const snapshot = () =>
    host.evaluate((el) => {
      const root = el.shadowRoot!;
      const view = root.querySelector<HTMLElement>(".conversation")!.getBoundingClientRect();
      const visible = (r: DOMRect) => r.width > 0 && r.height > 0 && r.bottom > view.top && r.top < view.bottom;
      const items: { id: string; top: number; left: number }[] = [];
      const welcome = root.querySelector<HTMLElement>(".welcome");
      if (welcome && !welcome.closest("[hidden]")) {
        const r = welcome.getBoundingClientRect();
        if (visible(r)) items.push({ id: "welcome", top: r.top, left: r.left });
      }
      root.querySelectorAll<HTMLElement>(".message").forEach((row, i) => {
        const bubble = row.querySelector<HTMLElement>(".bubble");
        if (bubble) {
          const r = bubble.getBoundingClientRect();
          if (visible(r)) items.push({ id: `msg-${i}-bubble`, top: r.top, left: r.left });
        }
        const status = row.querySelector<HTMLElement>(".status");
        if (status && getComputedStyle(status).clipPath === "none") {
          const r = status.getBoundingClientRect();
          if (visible(r)) items.push({ id: `msg-${i}-status`, top: r.top, left: r.left });
        }
      });
      return items;
    });

  const assertStillAtZero = async (label: string, trigger: () => Promise<void>) => {
    await ctrl.finishAll();
    const before = await snapshot();
    expect(before.length, `${label}: captured visible elements`).toBeGreaterThan(0);
    await ctrl.clearLog();
    await ctrl.pauseNew(true);
    await trigger();
    await expect(host.locator(".flight .fly")).toHaveCount(1);
    await ctrl.seekAll(0);
    const after = await snapshot();
    const afterById = new Map(after.map((item) => [item.id, item]));
    for (const prev of before) {
      const next = afterById.get(prev.id);
      expect(next, `${label}: ${prev.id} stayed visible at 0 ms`).toBeDefined();
      expect(Math.abs(next!.top - prev.top), `${label}: ${prev.id} top delta at 0 ms`).toBeLessThanOrEqual(1);
      expect(Math.abs(next!.left - prev.left), `${label}: ${prev.id} left delta at 0 ms`).toBeLessThanOrEqual(1);
    }
    await ctrl.pauseNew(false);
    await ctrl.finishAll();
  };

  // 1. Starters
  await launcher.click();
  await expect(starters).toHaveCount(4);
  await assertStillAtZero("starters", () => starters.nth(1).click());
  await expect(sent.last()).toContainText("Sent");

  // 2. Typed message
  api.say(api.lead, "Here are our delivery details.");
  await expect(received).toHaveCount(1);
  await field.fill("Thanks for the update");
  await assertStillAtZero("typed", () => send.click());
  await expect(sent.last()).toContainText("Sent");
  await expect(sent.first().locator(".status")).toHaveCSS("clip-path", "inset(50%)");

  // 3. Buttons
  api.say(api.lead, PROMPTS.buttons);
  await expect(received.last().locator(".choice")).toHaveCount(3);
  await assertStillAtZero("buttons", () => received.last().getByRole("button", { name: "Basic" }).click());
  await expect(sent.last()).toContainText("Sent");

  // 4. List
  api.say(api.lead, PROMPTS.list);
  await expect(received.last().locator(".choice")).toHaveCount(4);
  await assertStillAtZero("list", () =>
    received
      .last()
      .getByRole("button", { name: /Returns/ })
      .click(),
  );
  await expect(sent.last()).toContainText("Sent");

  // 5. Calendar
  api.say(api.lead, PROMPTS.date);
  await expect(received.last().locator("button.day")).toHaveCount(4);
  await assertStillAtZero("calendar", () =>
    received.last().getByRole("button", { name: "15, Friday - 15/01/2027" }).click(),
  );
  await expect(sent.last()).toContainText("Sent");
});
