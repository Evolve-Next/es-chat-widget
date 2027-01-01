// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createActions } from "../../../../src/webchat/actions";
import type { Submission } from "../../../../src/webchat/contract/visitor";
import { examples, without } from "../../../webchat/fake-api";
import { KEY, ORIGIN, STORED, World } from "../../../webchat/world";

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => expect(world.api.violations).toEqual([]));

const bodies = (route: string) =>
  world.api.requests
    .filter(({ method, path }) => `${method} ${path.replace("/api/v1/webchat", "")}` === route)
    .map(({ body }) => body as Record<string, unknown>);
const secrets = () => new Set(world.api.requests.map(({ headers }) => headers.authorization).filter(Boolean));

describe("before the first message", () => {
  it("opening and closing leaves nothing behind: no storage, no Lead, no socket, no secret", async () => {
    const tab = world.tab();
    tab.chat.open();
    await world.advance(120_000);
    tab.chat.minimise();
    await world.advance(120_000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], connection: null, isMemoryOnly: false });
    expect(world.storage.size).toBe(0);
    expect(world.api.leads).toEqual([]);
    expect(tab.socketsOpened).toBe(0);
    expect(secrets().size).toBe(0);
    expect(world.api.requests.map(({ path }) => path)).toEqual(["/api/v1/webchat/availability"]);
  });
});

describe("the first message", () => {
  it("starts one conversation with a random secret that is saved before the request", async () => {
    const tab = world.tab();
    tab.chat.open();
    const key = tab.chat.send("View pricing");
    expect(tab.state.items).toMatchObject([
      { key, id: null, sender: "visitor", status: "sending", content: { type: "text", text: "View pricing" } },
    ]);
    // Off to the API, and no answer yet
    await world.advance(15);
    const [stored] = [...world.storage].filter(([name]) => name.startsWith(`${STORED}id:`));
    expect(stored?.[1]).toContain(world.api.requests.at(-1)!.headers.authorization!.replace("Bearer ", ""));
    await world.advance(1000);

    expect(tab.state).toMatchObject({ phase: "active", connection: "live" });
    expect(tab.state.items).toMatchObject([{ key, id: world.api.lead.messages[0]!.id, status: "sent" }]);
    expect(world.api.lead.secret).toMatch(/^[\w-]{43}$/);
    expect(bodies("POST /conversations")).toEqual([
      {
        client_message_id: key,
        type: "text",
        text: { body: "View pricing" },
        // Where the Visitor is now, and how they came
        context: {
          page_url: "https://example.com/products/chair",
          page_title: "Office Chair",
          landing_page_url: "https://example.com/pricing",
          device_type: "desktop",
        },
      },
    ]);
    // The text is not kept once it is accepted
    expect([...world.storage.values()].join()).not.toContain("View pricing");
  });

  it("then reads the conversation, the history and the events, in this order", async () => {
    const tab = world.tab();
    tab.chat.open();
    await world.advance(1000);
    const before = world.api.requests.length;
    tab.chat.send("Hello");
    await world.advance(1000);
    const routes = world.api.requests.slice(before).map(({ method, path }) => `${method} ${path.split("?")[0]}`);
    expect(routes.filter((route) => !route.includes("availability"))).toEqual([
      "POST /api/v1/webchat/conversations",
      "GET /api/v1/webchat/conversation",
      "GET /api/v1/webchat/messages",
      "GET /api/v1/webchat/events",
    ]);
  });

  it("stays in one Lead with everything that follows, also what is sent right behind it", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("one");
    tab.chat.send("two");
    await world.advance(1000);
    tab.chat.send("three");
    await world.advance(1000);
    expect(world.api.lead.messages.map(({ text }) => (text as { body: string }).body)).toEqual(["one", "two", "three"]);
    expect(tab.texts).toEqual(["one", "two", "three"]);
    expect(world.api.count("POST /conversations")).toBe(1);
    // Later messages say where the Visitor is now
    expect(bodies("POST /messages").at(-1)!.context).toEqual(tab.current);
  });

  it("sends the same text twice when the Visitor does", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("Hello?");
    tab.chat.send("Hello?");
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello?", "Hello?"]);
    expect(new Set(tab.state.items.map(({ key }) => key)).size).toBe(2);
    expect(world.api.lead.messages).toHaveLength(2);
  });

  it("goes out while minimised too, without a socket", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("Hello");
    tab.chat.minimise();
    await world.advance(5000);
    expect(world.api.lead.messages).toHaveLength(1);
    expect(tab.socketsOpened).toBe(0);
  });

  it("ignores an empty text", () => {
    const tab = world.tab();
    expect(tab.chat.send("  \n ")).toBeNull();
    expect(tab.state.items).toEqual([]);
  });
});

describe("without storage", () => {
  it.each(["blocked", "full"] as const)("works in memory and says so (%s)", async (storage) => {
    const tab = world.tab({ storage });
    tab.chat.open();
    tab.chat.send("one");
    await world.advance(1000);
    tab.chat.send("two");
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "active", isMemoryOnly: true });
    expect(tab.texts).toEqual(["one", "two"]);
    expect(world.api.leads).toHaveLength(1);
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [] });
    tab.chat.send("three");
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(2);
  });
});

describe("when nobody answers", () => {
  it("tries again after 1, 2, 4, 8 and 16 seconds under the same ID, then lets the Visitor decide", async () => {
    const tab = world.tab();
    tab.chat.open();
    await world.advance(1000);
    world.api.refuseNext("POST /conversations", "SERVICE_UNAVAILABLE", 6);
    const key = tab.chat.send("Hello")!;
    await world.advance(60_000);
    const times = world.api.requests.filter(({ path }) => path.endsWith("/conversations")).map(({ at }) => at);
    expect(times.slice(1).map((at, index) => Math.round((at - times[index]!) / 1000))).toEqual([1, 2, 4, 8, 16]);
    expect(tab.state.items).toMatchObject([
      { key, status: "failed", failure: "SERVICE_UNAVAILABLE", canRetry: true, content: { text: "Hello" } },
    ]);
    tab.chat.retry(key);
    expect(tab.state.items[0]).toMatchObject({ key, status: "sending" });
    await world.advance(1000);
    expect(tab.state.items).toMatchObject([{ key, status: "sent" }]);
    expect(new Set(bodies("POST /conversations").map((body) => body.client_message_id))).toEqual(new Set([key]));
    expect(secrets().size).toBe(1);
  });

  it("spreads the retries, and waits as long as the API asks", async () => {
    world = new World({ random: () => 0.99 });
    const tab = world.tab();
    world.api.refuseNext("POST /conversations", "SERVICE_UNAVAILABLE_with_retry_after");
    world.api.refuseNext("POST /conversations", "SERVICE_UNAVAILABLE");
    tab.chat.send("Hello");
    await world.advance(20_000);
    const [first, second, third] = world.api.requests.map(({ at }) => at) as [number, number, number];
    expect(second - first).toBeGreaterThanOrEqual(5000);
    expect(third - second).toBeGreaterThan(2400);
    expect(third - second).toBeLessThan(2600);
  });

  it("Try again waits too, for as long as the API asked", async () => {
    const tab = world.tab();
    for (let i = 0; i < 6; i++) world.api.refuseNext("POST /conversations", "SERVICE_UNAVAILABLE_with_retry_after");
    tab.chat.send("Hello");
    let failed;
    for (let i = 0; i < 2000 && !failed; i++) {
      await world.advance(50);
      failed = tab.state.items.find(({ status }) => status === "failed");
    }
    const before = world.api.count("POST /conversations");
    const last = world.api.requests.at(-1)!.at;
    tab.chat.retry(failed!.key);
    await world.advance(20_000);
    expect(world.api.count("POST /conversations")).toBe(before + 1);
    expect(
      world.api.requests.filter(({ path }) => path.endsWith("/conversations")).at(-1)!.at - last,
    ).toBeGreaterThanOrEqual(5000);
    expect(tab.texts).toEqual(["Hello"]);
  });

  it("a wait too long for a browser's timer does not become none", async () => {
    const tab = world.tab();
    const handle = world.api.handle.bind(world.api);
    world.api.handle = (request) => {
      const { status } = handle(request);
      const payload = { code: "SERVICE_UNAVAILABLE", retry_after: 99_999_999 };
      return { status: status && 503, body: { status: 503, success: false, message: "", payload } };
    };
    tab.chat.send("Hello");
    await world.advance(23 * 3_600_000);
    expect(world.api.count("POST /conversations")).toBe(1);
    await world.advance(2 * 3_600_000);
    expect(world.api.count("POST /conversations")).toBe(2);
  });

  it.each(["request", "response"] as const)("a lost %s means one message in the end", async (what) => {
    const tab = world.tab();
    tab.chat.open();
    world.lose(what, "POST /conversations");
    tab.chat.send("one");
    await world.advance(5000);
    world.lose(what, "POST /messages");
    tab.chat.send("two");
    await world.advance(5000);
    expect(tab.texts).toEqual(["one", "two"]);
    expect(world.api.lead.messages).toHaveLength(2);
    expect(tab.state.items.map(({ status }) => status)).toEqual(["sent", "sent"]);
  });

  it("gives up on a request after 15 seconds", async () => {
    world = new World({ latency: () => 0 });
    const tab = world.tab();
    let slow = 20_000;
    world.latency = () => slow;
    tab.chat.send("Hello");
    await world.advance(15_100);
    slow = 1;
    await world.advance(30_000);
    expect(world.api.lead.messages).toHaveLength(1);
    expect(tab.state.items[0]!.status).toBe("sent");
  });

  it("waits offline without counting attempts, and sends when the connection returns", async () => {
    const tab = world.tab();
    tab.goOffline();
    tab.chat.open();
    tab.chat.send("Hello");
    await world.advance(3_600_000);
    expect(tab.state).toMatchObject({ isOnline: false, items: [{ status: "sending" }] });
    expect(world.api.requests).toEqual([]);
    tab.goOnline();
    await world.advance(1000);
    expect(tab.state).toMatchObject({ isOnline: true, items: [{ status: "sent" }] });
  });

  it("sends what had failed when the connection returns", async () => {
    const tab = world.tab();
    tab.chat.open();
    world.isUp = false;
    tab.chat.send("Hello");
    await world.advance(60_000);
    expect(tab.state.items[0]).toMatchObject({ status: "failed", failure: "NETWORK" });
    world.isUp = true;
    tab.goOffline();
    tab.goOnline();
    await world.advance(1000);
    expect(tab.state.items[0]).toMatchObject({ status: "sent" });
  });

  it.each([
    ["while it is being sent", 15],
    ["after it failed", 60_000],
  ])("sends it after a reload %s", async (_, wait) => {
    const tab = world.tab();
    tab.chat.open();
    world.isUp = false;
    const key = tab.chat.send("Hello");
    await world.advance(wait);
    tab.reload();
    expect(tab.state.items).toMatchObject([{ key, status: "sending" }]);
    world.isUp = true;
    await world.advance(5000);
    expect(tab.state.items).toMatchObject([{ key, status: "sent" }]);
    expect(world.api.lead.messages).toHaveLength(1);
  });
});

describe("refusals", () => {
  it("a send during which Web chat turns out to be disabled leaves nothing running", async () => {
    // The answer about the availability comes while the send waits for the lock
    world = new World({ latency: () => 25 });
    world.api.business.enabled = false;
    const tab = world.tab();
    tab.chat.open();
    await world.advance(48);
    tab.chat.send("Hello");
    await world.advance(5000);
    expect(tab.state.phase).toBe("hidden");
    const { ran } = world.clock;
    await world.advance(60_000);
    expect(world.clock.ran - ran).toBeLessThan(5);
  });

  const errors = examples("errors");
  const PERMANENT = ["INVALID_REQUEST", "VALIDATION_FAILED", "MESSAGE_ID_CONFLICT"];
  const LATER = ["CHAT_UNAVAILABLE"];

  it.each([...PERMANENT, ...LATER])("%s: keeps the text and does not try again by itself", async (code) => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("one");
    await world.advance(1000);
    world.api.refuseNext("POST /messages", code);
    const key = tab.chat.send("two")!;
    await world.advance(600_000);
    tab.goOffline();
    tab.goOnline();
    await world.advance(60_000);
    expect(world.api.count("POST /messages")).toBe(1);
    expect(tab.state.items.at(-1)).toMatchObject({
      key,
      status: "failed",
      failure: code,
      canRetry: LATER.includes(code),
      content: { type: "text", text: "two" },
    });
    tab.chat.retry(key);
    await world.advance(1000);
    expect(world.api.count("POST /messages")).toBe(LATER.includes(code) ? 2 : 1);
  });

  it("a refused message stands in nobody's way, and can be removed", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("one");
    await world.advance(1000);
    world.api.refuseNext("POST /messages", "VALIDATION_FAILED");
    const key = tab.chat.send("two")!;
    tab.chat.send("three");
    await world.advance(1000);
    expect(tab.texts).toEqual(["one", "three", "two (failed)"]);
    tab.reload();
    expect(tab.texts).toEqual(["two (failed)"]);
    tab.chat.discard(key);
    expect(tab.texts).toEqual([]);
    tab.reload();
    expect(tab.texts).toEqual([]);
  });

  it("unavailable: refuses what waits behind it, shows it, and looks again every minute", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("one");
    await world.advance(1000);
    world.api.business.isAvailable = false;
    tab.chat.send("two");
    tab.chat.send("three");
    await world.advance(1000);
    expect(tab.state.isAvailable).toBe(false);
    expect(tab.texts).toEqual(["one", "two (failed)", "three (failed)"]);
    expect(world.api.count("POST /messages")).toBe(1);
    const asked = world.api.count("GET /availability");
    await world.advance(59_000);
    expect(world.api.count("GET /availability")).toBe(asked);
    world.api.business.isAvailable = true;
    await world.advance(2000);
    expect(world.api.count("GET /availability")).toBe(asked + 1);
    expect(tab.state.isAvailable).toBe(true);
    // Back in service, but only the Visitor sends a refused message again
    await world.advance(120_000);
    expect(world.api.count("POST /messages")).toBe(1);
    expect(world.api.count("GET /availability")).toBe(asked + 1);
  });

  it("a rate limit: a countdown, then the waiting message goes out by itself", async () => {
    const tab = world.tab();
    tab.chat.open();
    for (let index = 1; index <= 21; index++) tab.chat.send(`message ${index}`);
    await world.advance(5000);
    expect(world.api.lead.messages).toHaveLength(20);
    const { limitedUntil, items } = tab.state;
    expect(limitedUntil).toBeGreaterThan(world.clock.time + 50_000);
    expect(items.at(-1)).toMatchObject({ status: "sending", content: { text: "message 21" } });
    const asked = world.api.count("POST /messages");
    await world.advance(limitedUntil! - world.clock.time - 100);
    expect(world.api.count("POST /messages")).toBe(asked);
    await world.advance(1000);
    expect(world.api.lead.messages).toHaveLength(21);
    expect(tab.state.limitedUntil).toBeNull();
    expect(new Set(tab.texts).size).toBe(21);
  });

  it.each(["ORIGIN_NOT_ALLOWED", "CHANNEL_DISABLED", "WIDGET_UPDATE_REQUIRED"])(
    "%s: stops everything and keeps the text",
    async (code) => {
      const tab = world.tab();
      tab.chat.open();
      tab.chat.send("one");
      await world.advance(1000);
      world.api.refuseNext("POST /messages", code);
      tab.chat.send("two");
      tab.chat.send("three");
      await world.advance(1000);
      expect(tab.state.phase).toBe(code === "WIDGET_UPDATE_REQUIRED" ? "outdated" : "hidden");
      expect(tab.socketsOpen).toBe(0);
      const asked = world.api.requests.length;
      expect(tab.chat.send("four")).toBeNull();
      tab.chat.open();
      tab.hide();
      tab.show();
      await world.advance(600_000);
      expect(world.api.requests).toHaveLength(asked);
      expect(tab.texts).toEqual(["one", "two (failed)", "three (failed)"]);
      // The conversation itself is not lost
      tab.reload();
      tab.chat.open();
      await world.advance(1000);
      expect(tab.texts).toEqual(["one", "two (failed)", "three (failed)"]);
      expect(tab.state.items.at(-1)!.canRetry).toBe(true);
    },
  );

  it("an API that no longer has Web chat: only GET /settings of the next page says so, the text stays", async () => {
    const tab = world.tab();
    tab.chat.open();
    await world.advance(100);
    const handle = world.api.handle.bind(world.api);
    world.api.handle = (request) => {
      handle(request);
      return { status: 404, body: examples("old_api").route_not_deployed! };
    };
    tab.chat.send("Hello");
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "welcome", ended: null });
    expect(tab.texts).toEqual(["Hello (sending)"]);
  });

  it.each(
    Object.entries(
      examples<{ request: Record<string, unknown>; response: { payload: { code: string } } }>("refusal_cases"),
    ),
  )("pinned case %s", async (_, { request, response }) => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("Hello");
    await world.advance(1000);
    const key = tab.chat.send(without(request, "client_message_id") as Submission)!;
    await world.advance(60_000);
    expect(world.api.count("POST /messages")).toBe(1);
    expect(tab.state.items.find((item) => item.key === key)).toMatchObject({
      status: "failed",
      failure: response.payload.code,
      canRetry: false,
      content: { type: "outgoing" },
    });
  });

  it("knows every code of the contract", () => {
    // A new code gets a look before the widget meets it
    expect(Object.keys(errors).filter((code) => !code.includes("with_"))).toHaveLength(22);
  });

  it("only a text can start a conversation", () => {
    const tab = world.tab();
    expect(tab.chat.send({ type: "reaction", reaction: { message_id: "msg_1234", emoji: "👍" } })).toBeNull();
    expect(world.storage.size).toBe(0);
  });
});

it("asks for nothing that names the Visitor outside the Authorization header", async () => {
  const tab = world.tab();
  tab.chat.open();
  tab.chat.send("Hello");
  await world.advance(1000);
  const { secret } = world.api.lead;
  for (const { path, headers, body } of world.api.requests) {
    expect(path).not.toContain(secret);
    expect(JSON.stringify(body ?? {})).not.toContain(secret);
    expect(headers["x-widget-key"]).toBe(KEY);
  }
  expect(world.api.lead.origin).toBe(ORIGIN);
});

it("the Visitor can still react when the chat refuses a queued text", async () => {
  const tab = world.tab();
  tab.chat.open();
  tab.chat.send("Hello");
  await world.advance(500);
  const message = world.api.say(world.api.lead, "Answer");
  await world.advance(100);
  const actions = createActions(tab.chat);
  world.api.business.isAvailable = false;
  tab.chat.send("Billable");
  expect(actions.react(message.id, "👍")).toBe(true);
  await world.advance(500);
  expect(tab.state.isAvailable).toBe(false);
  expect(tab.state.capabilities.canReact).toBe(true);
  expect(world.api.violations).toEqual([]);
  expect(tab.state.items.find(({ id }) => id === message.id)!.reactions.visitor).toBe("👍");
});

it("the Visitor’s text waits for the remaining retry delay after a reload", async () => {
  const tab = world.tab();
  world.api.refuseNext("POST /conversations", "SERVICE_UNAVAILABLE_with_retry_after");
  tab.chat.send("Hello");
  await world.advance(500);
  tab.reload();
  await world.advance(1000);
  expect(world.api.count("POST /conversations")).toBe(1);
});

it("offline and rate-limited waiting texts both go out by themselves after a page reload", async () => {
  const tab = world.tab();
  tab.chat.open();
  tab.chat.send("Hello");
  await world.advance(1000);
  expect(world.api.lead.messages).toHaveLength(1);

  // Offline across reload: waits until online returns, then sends automatically
  tab.goOffline();
  tab.chat.send("Sent offline");
  await world.advance(1000);
  expect(tab.state.items.at(-1)).toMatchObject({ status: "sending", content: { text: "Sent offline" } });
  tab.reload();
  tab.chat.open();
  await world.advance(5000);
  expect(world.api.lead.messages).toHaveLength(1);
  expect(tab.state.items.at(-1)).toMatchObject({ status: "sending", content: { text: "Sent offline" } });
  tab.goOnline();
  await world.advance(1000);
  expect(world.api.lead.messages).toHaveLength(2);

  // Rate-limited across reload: waits out the retry delay, then sends automatically
  world.api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
  tab.chat.send("One too many");
  await world.advance(500);
  expect(tab.state.limitedUntil).not.toBeNull();
  const wait = tab.state.limitedUntil! - world.clock.time;
  tab.reload();
  tab.chat.open();
  await world.advance(Math.max(wait - 1000, 500));
  expect(world.api.lead.messages).toHaveLength(2);
  await world.advance(2000);
  expect(world.api.lead.messages).toHaveLength(3);
  expect(tab.state.items.at(-1)).toMatchObject({ status: "sent", content: { text: "One too many" } });
});

it.each([-3600000, 3600000])("a clock adjustment of %i does not strand a waiting text", async (shift) => {
  const tab = world.tab();
  world.api.refuseNext("POST /conversations", "SERVICE_UNAVAILABLE_with_retry_after");
  tab.chat.send("Hello");
  await world.advance(500);
  world.clock.skip(shift);
  tab.reload();
  await world.advance(5500);
  expect(world.api.lead.messages).toHaveLength(1);
});
