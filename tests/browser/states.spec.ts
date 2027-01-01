/** What the chat shows when something is wrong or has to wait, and that axe finds nothing in any of it. */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import type { Chat, PageOptions, Visit } from "./harness.ts";
import { chat, draftBeforeClosing, findings, newNetwork, readAll, startChat, visit } from "./harness.ts";

const DAY = 86_400_000;

const say = async (parts: Chat, text: string) => {
  await parts.field.fill(text);
  await parts.field.press("Enter");
};

interface State {
  options?: PageOptions;
  reach: (page: Page, visited: Visit, parts: Chat) => Promise<unknown>;
}

/** Each state, reached as a Visitor does. */
const STATES: Record<string, State> = {
  conversation: {
    reach: async (page, { network }, parts) => {
      const { api } = network;
      await startChat(page, network);
      api.say(api.lead, "*Yes*, see https://example.com or use `CODE`.");
      api.react(api.lead, api.lead.messages[0]!.id, "👍");
      await expect(parts.received).toHaveCount(1);
      await expect(parts.sent.locator(".reaction")).toBeVisible();
    },
  },
  "older messages and news below": {
    reach: async (page, { network }, parts) => {
      const { api } = network;
      await startChat(page, network);
      for (let index = 0; index < 50; index++) api.say(api.lead, `Message ${index}`);
      await expect(parts.received).toHaveCount(50);
      await readAll(parts, network);
      await page.reload();
      await parts.launcher.click();
      await expect(parts.received).toHaveCount(30);
      // One step up, not so far that older messages load
      await parts.host.locator(".conversation").evaluate((element) => (element.scrollTop -= 400));
      await page.waitForTimeout(100);
      api.say(api.lead, "News");
      await expect(parts.jump).toBeVisible();
    },
  },
  loading: {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      await page.reload();
      await expect(parts.launcher).toBeVisible();
      network.goDown();
      await parts.launcher.click();
      await expect(parts.host.getByText("Loading your chat…")).toBeVisible();
      await expect(parts.strip).toHaveText("Reconnecting…");
    },
  },
  offline: {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      await page.context().setOffline(true);
      await expect(parts.strip).toHaveText("You are offline. Messages go out when you are back.");
      await say(parts, "Sent from a tunnel");
      await expect(parts.sent.last()).toContainText("Waiting. It goes out by itself.");
      expect(network.api.lead.messages).toHaveLength(1);
    },
  },
  unavailable: {
    reach: async (_, { network }, parts) => {
      network.api.business.isAvailable = false;
      await parts.launcher.click();
      await expect(parts.unavailable).toBeVisible();
    },
  },
  "rate limit": {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      network.api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
      await say(parts, "One too many");
      await expect(
        parts.host.getByText(/^Too many messages at once\. You can go on in \d+ seconds?\.$/).first(),
      ).toBeVisible();
    },
  },
  verifying: {
    reach: async (_, { network }, parts) => {
      network.api.business.needsVerification = true;
      network.verification = "is slow";
      await parts.launcher.click();
      await say(parts, "Hello");
      await expect(parts.host.locator(".check")).toContainText("Cloudflare Turnstile");
    },
  },
  "failed verification": {
    reach: async (_, { network }, parts) => {
      network.api.business.needsVerification = true;
      network.verification = "fails";
      await parts.launcher.click();
      await say(parts, "Hello");
      await expect(parts.sent).toContainText("We couldn't verify your request. Please try again.");
    },
  },
  expired: {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      network.api.lead.lastMessageAt -= 31 * DAY;
      await say(parts, "Is my order on its way?");
      await expect(parts.host.getByText("Your previous chat has expired.").last()).toBeVisible();
    },
  },
  revoked: {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      network.api.end(network.api.lead, "CONVERSATION_REVOKED");
      await expect(parts.host.getByText("Your previous chat has ended.").last()).toBeVisible();
      await expect(parts.message).toHaveCount(0);
    },
  },
  "ended beside a chat of another tab": {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      const other = await page.context().newPage();
      await visit(other, { network });
      const there = chat(other);
      await there.launcher.click();
      await expect(there.message).toHaveCount(1);
      network.api.lead.lastMessageAt -= 31 * DAY;
      await say(parts, "Is my order on its way?");
      await there.host.getByRole("button", { name: "Start new chat" }).click();
      await say(there, "Hello again");
      await expect(parts.host.getByRole("button", { name: "Send in this chat" })).toBeVisible();
      await expect(parts.sent).toHaveText(/Hello again.*Sent/);
      await page.bringToFront();
    },
  },
  "ended, and this version is outdated": {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      network.api.lead.lastMessageAt -= 31 * DAY;
      // The first question of the next chat
      network.api.refuseNext("GET /availability", "WIDGET_UPDATE_REQUIRED");
      await say(parts, "Is my order on its way?");
      await expect(parts.host.locator(".outdated")).toBeVisible();
      await expect(parts.host.locator(".outdated")).toContainText("Copy it before you refresh the page.");
    },
  },
  "memory only": {
    reach: async (page, { network }, parts) => {
      await page.addInitScript(() =>
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new DOMException("The operation is insecure.", "SecurityError");
          },
        }),
      );
      await page.reload();
      await startChat(page, network);
      await expect(parts.host.locator(".memory-only")).toBeVisible();
    },
  },
  "incomplete reset": {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      network.isUp = false;
      await parts.menuButton.click();
      await parts.menu.getByRole("menuitem", { name: "Start new chat" }).click();
      await parts.host.getByRole("button", { name: "Start new chat" }).click();
      await expect(parts.host.locator(".incomplete")).toBeVisible();
      await expect(parts.message).toHaveCount(0);
    },
  },
  "question before a reset": {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      await parts.menuButton.click();
      await parts.menu.getByRole("menuitem", { name: "Start new chat" }).click();
      await expect(parts.host.getByRole("alertdialog")).toBeVisible();
    },
  },
  "update required": {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      network.api.refuseNext("POST /messages", "WIDGET_UPDATE_REQUIRED");
      await say(parts, "Hello?");
      await expect(parts.host.getByText("This chat has been updated.").last()).toBeVisible();
    },
  },
  "text over the limit": {
    reach: async (_, __, parts) => {
      await parts.launcher.click();
      await parts.field.fill("a".repeat(4100));
      await expect(parts.host.locator("#counter")).toContainText("4 characters too long");
      await expect(parts.host.locator("#counter")).toHaveClass(/error/);
    },
  },
  "typing cursor": {
    reach: async (page, { network }, parts) => {
      await startChat(page, network);
      network.api.signal(network.api.lead, { event: "typing.changed", data: { typing: true } });
      await expect(parts.host.locator(".wait .stroke")).toBeVisible();
    },
  },
  "waiting text": {
    reach: async (page, { network }, parts) => {
      await page.clock.install();
      await page.reload();
      await startChat(page, network);
      await page.clock.runFor(6500);
      await expect(parts.host.locator(".later")).toBeVisible();
    },
  },
  "person, shown time and quiet time lines": {
    reach: async (page, { network }, parts) => {
      const { api } = network;
      await startChat(page, network);
      const first = api.say(api.lead, "Yesterday's message.");
      first.created_at = new Date(Date.now() - DAY - 7_200_000).toISOString();
      const second = api.say(api.lead, "Two hours later.");
      second.created_at = new Date(Date.now() - DAY).toISOString();
      const handle = api.handle.bind(api);
      api.handle = (request) => {
        const answer = handle(request);
        if (request.method === "GET" && request.path.split("?")[0]?.endsWith("/messages")) {
          const { messages } = answer.body.payload as { messages: { sender: string; sender_name?: string }[] };
          for (const message of messages) if (message.sender === "business") message.sender_name = "Maya";
        }
        return answer;
      };
      await page.reload();
      await parts.launcher.click();
      await expect(parts.host.locator(".person")).toHaveText("Maya");
      await expect(parts.host.locator(".break").first()).toBeVisible();
      await parts.received.last().click();
      await expect(parts.host.locator(".business .extra").last()).toHaveCSS("opacity", "1");
    },
  },
};

const LOOKS: Record<string, PageOptions> = {
  default: {},
  dark: { html: { css: "body{background:#16181a;color:white}" } },
  "light brand colour": { settings: "light-colour" },
  "arabic, right to left": { settings: "arabic", html: { attributes: 'dir="rtl"' } },
};

test.describe("axe finds nothing", () => {
  for (const [name, { reach, options }] of Object.entries(STATES)) {
    for (const [look, page_] of Object.entries(LOOKS)) {
      test(`${name}, ${look}`, async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        const visited = await visit(page, { ...options, ...page_ });
        await reach(page, visited, chat(page));
        await expect(chat(page).dialog).toHaveCSS("color-scheme", look === "dark" ? "dark" : "light");
        expect(await findings(page)).toEqual([]);
        expect(visited.errors).toEqual([]);
        expect(visited.network.api.violations).toEqual([]);
      });
    }
  }
});

test.describe("at 200% zoom and more, everything stays in reach", () => {
  // 1280×800 at 200%, and at 400%
  for (const size of [
    { width: 640, height: 400 },
    { width: 320, height: 256 },
  ]) {
    for (const [name, { reach, options }] of Object.entries(STATES)) {
      test(`${name}, ${size.width}×${size.height}`, async ({ page }) => {
        await page.setViewportSize(size);
        const visited = await visit(page, options);
        const parts = chat(page);
        await reach(page, visited, parts);
        // Wait for opening slide-in animations (rule 13) to finish before checking resting horizontal overflow
        await page.evaluate(() =>
          Promise.all(
            document
              .querySelector("es-webchat")!
              .shadowRoot!.getAnimations()
              .filter((a) => a.effect?.getTiming().iterations !== Infinity)
              .map((a) => a.finished.catch(() => {})),
          ),
        );
        const view = (await parts.host.locator(".conversation").boundingBox())!;
        expect(view.height).toBeGreaterThanOrEqual(48);
        await expect(name === "unavailable" ? parts.unavailable : parts.field).toBeInViewport({ ratio: 0.99 });
        const cut = await parts.dialog.evaluate((panel) =>
          [...panel.querySelectorAll<HTMLElement>("*")]
            .filter((element) => element.clientWidth && element.scrollWidth > element.clientWidth + 1)
            // What only a screen reader gets, and the name, which ends in dots
            .filter((element) => !element.closest(".sr-only, .name"))
            .map((element) => element.outerHTML),
        );
        expect(cut).toEqual([]);
      });
    }
  }
});

test("offline and back: sent once, and the strip goes", async ({ page }) => {
  const visited = await visit(page);
  const { api } = visited.network;
  const parts = chat(page);
  await STATES.offline!.reach(page, visited, parts);
  await page.context().setOffline(false);
  await expect(parts.sent.last()).toContainText("Sent", { timeout: 15_000 });
  await expect(parts.strip).toBeHidden({ timeout: 15_000 });
  expect(api.lead.messages).toHaveLength(2);
  expect(api.violations).toEqual([]);
});

test("the API goes away and returns: reconnecting, then what was missed", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { strip, received } = await startChat(page, network);
  network.goDown();
  await expect(strip).toHaveText("Reconnecting…", { timeout: 6000 });
  api.say(api.lead, "Said meanwhile");
  network.isUp = true;
  await expect(received).toHaveText("Said meanwhile", { timeout: 20_000 });
  await expect(strip).toBeHidden();
});

test("unavailable: Try again asks at once, and the draft goes out when it is over", async ({ page }) => {
  const network = newNetwork();
  const { api } = network;
  api.business.isAvailable = false;
  await visit(page, { network });
  const parts = chat(page);
  const { unavailable, field, sent, host, announcer } = parts;
  await draftBeforeClosing(page, "Hello");
  await expect(unavailable).toContainText("We're currently unavailable.");
  await expect(unavailable.getByRole("link", { name: /Continue on WhatsApp/ })).toBeVisible();

  expect(api.leads).toEqual([]);
  const again = host.getByRole("button", { name: "Try again" });
  const asked = api.count("GET /availability");
  await again.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => api.count("GET /availability")).toBe(asked + 1);
  await expect(unavailable).toBeVisible();
  await expect(announcer).toContainText("We're currently unavailable.");
  api.business.isAvailable = true;
  await again.click();
  await expect(unavailable).toBeHidden();
  // The button is gone, and nothing was sent by itself
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Hello");
  expect(api.leads).toEqual([]);
  await field.press("Enter");
  await expect(sent).toContainText("Sent");
});

test("a message that arrives while the business stops: kept, and sent once on request", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const parts = await startChat(page, network);
  api.business.isAvailable = false;
  await say(parts, "Too late");
  await expect(parts.unavailable).toBeVisible();
  await expect(parts.sent.last()).toContainText("Not sent");
  api.business.isAvailable = true;
  await expect(parts.host.getByRole("button", { name: "Try again" })).toHaveCount(1);
  await parts.unavailable.getByRole("button").click();
  await expect(parts.unavailable).toBeHidden();
  await parts.sent.last().getByRole("button", { name: "Try again" }).click();
  await expect(parts.sent.last()).toContainText("Sent");
  await expect(parts.field).toBeFocused();
  expect(api.lead.messages).toHaveLength(2);
});

test("rate limit: counts down, keeps a draft, then sends the waiting message", async ({ page }) => {
  await page.clock.install();
  const { network } = await visit(page);
  const { api } = network;
  const parts = await startChat(page, network);
  const { host, field, sent, announcer } = parts;
  api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
  await say(parts, "One too many");
  const hint = host.locator(".hint").first();
  await expect(hint).toHaveText("Too many messages at once. You can go on in 12 seconds.");
  await page.clock.runFor(4000);
  await expect(hint).toHaveText("Too many messages at once. You can go on in 8 seconds.");
  await say(parts, "A draft");
  await expect(field).toHaveValue("A draft");
  expect(api.lead.messages).toHaveLength(1);
  // The countdown is not read out every second: once by itself, once for the refused send
  expect(await announcer.innerText()).toMatch(/Too many[^]*in 12 seconds\.\s+Too many[^]*in 8 seconds\.$/);
  await page.clock.runFor(9000);
  await expect(sent.last()).toContainText("Sent");
  await expect(hint).toBeHidden();
  await field.press("Enter");
  await expect.poll(() => api.lead.messages.length).toBe(3);
});

test("verification: fails, keeps the message, and passes on the next try with one Lead", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const parts = chat(page);
  await STATES["failed verification"]!.reach(page, { network } as Visit, parts);
  await expect(parts.sent.getByRole("link", { name: /Continue on WhatsApp/ })).toBeVisible();
  expect(api.leads).toEqual([]);
  await expect(parts.starters).toHaveCount(4);
  network.verification = "passes";
  await parts.sent.getByRole("button", { name: "Try again" }).click();
  await expect(parts.sent).toContainText("Sent");
  expect(api.lead.messages).toHaveLength(1);
  expect(api.violations).toEqual([]);
});

test("a starter after a failed first message goes out, once", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const parts = chat(page);
  await STATES["failed verification"]!.reach(page, { network } as Visit, parts);
  await expect(parts.starters).toHaveCount(4);
  network.verification = "passes";
  await parts.starters.first().dblclick();
  await expect(parts.sent.filter({ hasText: "View pricing" })).toContainText("Sent");
  await expect(parts.sent).toHaveCount(2);
  expect(api.lead.messages.map(({ text }) => text)).toEqual([{ body: "View pricing" }]);
  // The failed one can still be sent
  await parts.sent.filter({ hasText: "Hello" }).getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => api.lead.messages.length).toBe(2);
  expect(api.violations).toEqual([]);
});

test("expired: the draft is kept, and only a yes starts a new chat", async ({ page }) => {
  const visited = await visit(page);
  const { api } = visited.network;
  const parts = chat(page);
  const { host, field, message, sent, starters } = parts;
  await STATES.expired!.reach(page, visited, parts);
  await expect(message).toHaveCount(0);
  await expect(host.locator(".draft")).toHaveText("Is my order on its way?");
  expect(api.leads).toHaveLength(1);
  await host.getByRole("button", { name: "Keep as a draft" }).click();
  await expect(field).toHaveValue("Is my order on its way?");
  await expect(field).toBeFocused();
  await expect(starters).toHaveCount(4);
  await page.waitForTimeout(300);
  expect(api.leads).toHaveLength(1);
  await field.press("Enter");
  await expect(sent).toContainText("Sent");
  expect(api.leads).toHaveLength(2);
  // Again, and this time yes
  await expect.poll(() => api.leads[1]!.sockets.size).toBe(1);
  api.say(api.leads[1]!, "Welcome back");
  await expect(parts.received).toHaveText("Welcome back");
  api.leads[1]!.lastMessageAt -= 31 * DAY;
  await say(parts, "Hello again");
  await host.getByRole("button", { name: "Send in a new chat" }).click();
  await expect(sent).toContainText("Sent");
  expect(api.leads).toHaveLength(3);
  expect(api.leads[2]!.messages.map(({ text }) => text)).toEqual([{ body: "Hello again" }]);
});

test("ended while its messages load: the Visitor hears it. Found on opening: a plain welcome", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { host, launcher, starters, field } = await startChat(page, network);
  await page.reload();
  network.lose("response", "GET /messages", 50);
  await launcher.click();
  await expect(host.getByText("Loading your chat…")).toBeVisible();
  await expect.poll(() => api.count("GET /messages")).toBeGreaterThan(2);
  api.end(api.lead, "CONVERSATION_EXPIRED");
  await expect(host.locator(".ended")).toContainText("Your previous chat has expired.", { timeout: 15_000 });
  await host.getByRole("button", { name: "Start new chat" }).click();
  await expect(host.locator(".ended")).toBeHidden();
  await expect(field).toBeFocused();

  await say(chat(page), "Hello again");
  await expect.poll(() => api.leads.length).toBe(2);
  await page.reload();
  api.leads[1]!.over = "CONVERSATION_EXPIRED";
  await launcher.click();
  await expect(starters).toHaveCount(4);
  await page.waitForTimeout(500);
  await expect(host.locator(".ended")).toHaveCount(0);
});

test("ended right after the first message: the Visitor hears it", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const parts = chat(page);
  network.lose("response", "GET /messages", 50);
  await parts.launcher.click();
  await say(parts, "Hello");
  await expect(parts.sent).toContainText("Sent");
  api.end(api.lead, "CONVERSATION_REVOKED");
  await expect(parts.host.locator(".ended")).toContainText("Your previous chat has ended.", { timeout: 15_000 });
  await expect(parts.message).toHaveCount(0);
});

test("ended in one tab: the other says so too, and a text left over goes into the chat that started since", async ({
  page,
}) => {
  const visited = await visit(page);
  const { api } = visited.network;
  const parts = chat(page);
  await STATES["ended beside a chat of another tab"]!.reach(page, visited, parts);
  await expect(parts.host.locator(".draft")).toHaveText("Is my order on its way?");
  await parts.host.getByRole("button", { name: "Send in this chat" }).click();
  await expect(parts.sent).toHaveCount(2);
  await expect(parts.sent.last()).toContainText("Sent");
  await expect(parts.host.locator(".ended")).toBeHidden();
  expect(api.leads).toHaveLength(2);
  expect(api.leads[1]!.messages).toHaveLength(2);
  expect(api.violations).toEqual([]);
});

test("a chat that the API forgot ends without a question when nothing was being sent", async ({ page }) => {
  const visited = await visit(page);
  const parts = chat(page);
  await STATES.revoked!.reach(page, visited, parts);
  await parts.host.getByRole("button", { name: "Start new chat" }).click();
  await expect(parts.host.locator(".ended")).toBeHidden();
  await say(parts, "Hello again");
  await expect(parts.sent).toContainText("Sent");
  expect(visited.network.api.leads).toHaveLength(2);
});

test("blocked storage: works, warns, and a reload starts over", async ({ page }) => {
  const visited = await visit(page);
  const parts = chat(page);
  await STATES["memory only"]!.reach(page, visited, parts);
  await page.reload();
  await parts.launcher.click();
  await expect(parts.starters).toHaveCount(4);
  await expect(parts.message).toHaveCount(0);
  // Nothing to lose yet, so no warning
  await expect(parts.host.locator(".memory-only")).toHaveCount(0);
});

test("a reset that the API did not hear of is finished later", async ({ page }) => {
  const visited = await visit(page);
  const { network } = visited;
  const { api } = network;
  const parts = chat(page);
  await STATES["incomplete reset"]!.reach(page, visited, parts);
  await expect(parts.starters).toHaveCount(4);
  expect(api.lead.over).toBeNull();
  network.isUp = true;
  await expect.poll(() => api.lead.over, { timeout: 15_000 }).toBe("CONVERSATION_REVOKED");
  await expect(parts.host.locator(".incomplete")).toHaveCount(0);
});

test("an outdated version sends nothing more and keeps the draft", async ({ page }) => {
  const visited = await visit(page);
  const parts = chat(page);
  await STATES["update required"]!.reach(page, visited, parts);
  // It waits for the refreshed page: neither button could do anything for it here
  await expect(parts.sent.last()).toContainText("Not sent");
  await expect(parts.sent.last().getByRole("button")).toHaveCount(0);
  const count = visited.network.api.requests.length;
  await say(parts, "Still there?");
  await expect(parts.field).toHaveValue("Still there?");
  await page.waitForTimeout(500);
  expect(visited.network.api.requests).toHaveLength(count);
});

test("switched off while the chat is open: everything goes, and the page stays", async ({ page }) => {
  const { network, errors, console } = await visit(page);
  const { api } = network;
  const parts = await startChat(page, network);
  api.business.enabled = false;
  await say(parts, "Hello?");
  await expect(page.locator("es-webchat")).toHaveCount(0);
  expect(console.filter((line) => line.startsWith("[Web chat] Hidden"))).toHaveLength(1);
  await page.getByRole("button", { name: "Add to cart" }).click();
  expect(errors).toEqual([]);
});

test("an update that is required does not take away the text the question is about", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { field, host, close, launcher } = await startChat(page, network);
  api.lead.lastMessageAt -= 31 * DAY;
  await field.fill("A long question about my order");
  await field.press("Enter");
  await expect(host.locator(".draft")).toBeVisible();
  await close.click();
  api.refuseNext("GET /availability", "WIDGET_UPDATE_REQUIRED");
  await launcher.click();
  await expect(host.locator(".outdated")).toBeVisible();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  const isKept =
    stored.includes("A long question") ||
    (await field.inputValue()).includes("A long question") ||
    (await host.locator(".conversation").innerText()).includes("A long question");
  expect(isKept).toBe(true);
});

test("the question about an unsent text is right after another tab started the new chat", async ({ context }) => {
  const one = await context.newPage();
  const { network } = await visit(one);
  const { api } = network;
  const first = await startChat(one, network);
  const two = await context.newPage();
  await visit(two, { network });
  const second = chat(two);
  await second.launcher.click();
  await expect(second.message).toHaveCount(1);
  api.lead.lastMessageAt -= 31 * DAY;
  await first.field.fill("From one");
  await first.field.press("Enter");
  await expect(first.host.locator(".draft")).toHaveText("From one");
  const start = second.host.getByRole("button", { name: "Start new chat" });
  if (await start.isVisible()) await start.click();
  await second.field.fill("From two");
  await second.field.press("Enter");
  if (await second.host.getByRole("button", { name: "Send in a new chat" }).isVisible())
    await second.host.getByRole("button", { name: "Send in a new chat" }).click();
  await expect.poll(() => api.leads.length).toBe(2);
  await expect(first.message.filter({ hasText: "From two" })).toBeVisible();
  const says = (await first.host.locator(".ended").innerText()).replace(/\s+/g, " ");
  // The button names the place too, so it is not "Send in a new chat" any more
  await first.host.getByRole("button", { name: "Send in this chat" }).click();
  await expect.poll(() => api.leads[1]!.messages.length).toBe(2);
  // It went to the chat that runs, so nothing may have promised another one
  expect(api.leads).toHaveLength(2);
  expect(says).not.toContain("starts a new chat");
  expect(says).toContain("Sending it adds it to this chat.");
  expect(says).not.toContain("Send in a new chat");
});

test("several states at once: only the most important one shows", async ({ page }) => {
  const { network } = await visit(page);
  const { api } = network;
  const { field, unavailable, strip, host } = await startChat(page, network);
  const limit = host.locator(".hint").first();
  api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
  await field.fill("One too many");
  await field.press("Enter");
  await expect(limit).toBeVisible();
  api.business.isAvailable = false;
  api.signal(api.lead, {
    event: "availability.changed",
    data: {
      available: false,
      can_start: false,
      can_send: false,
      can_upload: false,
      can_react: false,
      can_submit_csat: false,
      retry_after: null,
    },
  });
  await expect(unavailable).toBeVisible();
  await expect(limit).toBeHidden();
  await page.context().setOffline(true);
  await expect(strip).toContainText("You are offline.");
  await expect(unavailable).toBeHidden();
  await expect(limit).toBeHidden();
  await page.context().setOffline(false);
  await expect(unavailable).toBeVisible();
  await expect(strip).toBeHidden();
  expect(api.violations).toEqual([]);
});

test("Cloudflare's notice stays for five seconds after a quick check, and longer while its link has focus", async ({
  page,
}) => {
  await page.clock.install();
  const { network } = await visit(page);
  network.api.business.needsVerification = true;
  const parts = chat(page);
  const link = parts.host.getByRole("link", { name: "Cloudflare's privacy terms" });
  await parts.launcher.click();
  await say(parts, "Hello");
  await expect(parts.sent).toContainText("Sent");
  await expect(link).toBeVisible();
  await page.clock.runFor(3000);
  await expect(link).toBeVisible();
  await link.focus();
  await page.clock.runFor(4000);
  await expect(link).toBeFocused();
  await parts.field.focus();
  await page.clock.runFor(100);
  await expect(link).toBeHidden();
});

test("Cloudflare's notice stays as long as the check takes", async ({ page }) => {
  await page.clock.install();
  const { network } = await visit(page);
  network.api.business.needsVerification = true;
  network.verification = "is slow";
  const parts = chat(page);
  await parts.launcher.click();
  await say(parts, "Hello");
  const link = parts.host.getByRole("link", { name: "Cloudflare's privacy terms" });
  await expect(link).toBeVisible();
  await page.clock.runFor(12_000);
  await expect(link).toBeVisible();
});

test("the verification line fits in place at 320 px and keeps keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.install();
  const { network } = await visit(page);
  network.api.business.needsVerification = true;
  const parts = chat(page);
  await parts.launcher.click();
  const foot = parts.host.locator(".foot");
  const check = parts.host.locator(".check");
  const before = await foot.boundingBox();
  await say(parts, "Hello");
  await expect(check).toBeVisible();
  expect(await check.boundingBox()).toEqual(before);
  await parts.send.focus();
  await page.keyboard.press("Tab");
  const link = check.getByRole("link");
  await expect(link).toBeFocused();
  await page.clock.runFor(6000);
  await expect(link).toBeFocused();
  await parts.field.focus();
  await page.clock.runFor(100);
  await expect(foot).toBeVisible();
  expect(await foot.boundingBox()).toEqual(before);
});
