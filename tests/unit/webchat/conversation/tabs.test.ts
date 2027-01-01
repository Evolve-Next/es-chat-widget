// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Tab } from "../../../webchat/world";
import { ORIGIN, World } from "../../../webchat/world";

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => expect(world.api.violations).toEqual([]));

const open = (options = {}): Tab => {
  const tab = world.tab(options);
  tab.chat.open();
  return tab;
};
const talking = async (options = {}): Promise<Tab> => {
  const tab = open(options);
  tab.chat.send("Hello");
  await world.advance(1000);
  world.api.say(world.api.lead, "Hi!");
  await world.advance(1000);
  return tab;
};
/** Two tabs with the same open conversation. */
const two = async (): Promise<[Tab, Tab]> => {
  const one = open();
  one.chat.send("Hello");
  await world.advance(1000);
  const other = open();
  await world.advance(1000);
  return [one, other];
};
/** How often each message was handed to the API. */
const sendsPerMessage = () => {
  const ids = world.api.requests
    .filter(({ method }) => method === "POST")
    .map(({ body }) => (body as { client_message_id: string }).client_message_id);
  return [...new Set(ids)].map((id) => ids.filter((other) => other === id).length);
};

describe("first messages at the same moment", () => {
  it("without locks: the tabs wait until each can read what the other wrote", async () => {
    world = new World({ locks: false, storageLag: 50 });
    const tabs = [open(), open()];
    tabs[0]!.chat.send("one");
    await world.advance(20);
    tabs[1]!.chat.send("other");
    await world.advance(3000);
    expect(world.api.leads).toHaveLength(1);
    expect(sendsPerMessage()).toEqual([1, 1]);
    for (const tab of tabs) expect(tab.texts.sort()).toEqual(["one", "other"]);
  });

  it.each([
    ["with locks", true],
    ["without locks", false],
  ])("become one conversation (%s)", async (_, locks) => {
    world = new World({ locks });
    const tabs = [open(), open(), open()];
    tabs.forEach((tab, index) => tab.chat.send(`from ${index}`));
    await world.advance(3000);
    expect(world.api.lead.messages).toHaveLength(3);
    expect(new Set(world.api.requests.map(({ headers }) => headers.authorization).filter(Boolean)).size).toBe(1);
    for (const tab of tabs) expect(tab.texts.sort()).toEqual(["from 0", "from 1", "from 2"]);
    expect(sendsPerMessage()).toEqual([1, 1, 1]);
  });

  it("the first acknowledgement is lost, and the page reloaded: one Lead, two messages", async () => {
    const [one, other] = [open(), open()];
    world.lose("response", "POST /conversations");
    one.chat.send("one");
    other.chat.send("other");
    await world.advance(25);
    one.reload();
    one.chat.open();
    await world.advance(5000);
    expect(world.api.lead.messages).toHaveLength(2);
    for (const tab of [one, other]) expect(tab.texts.sort()).toEqual(["one", "other"]);
  });

  it("tabs that cannot share storage have conversations of their own", async () => {
    open().chat.send("a");
    open({ storage: "blocked" }).chat.send("b");
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(2);
  });
});

describe("a tab beside the one that writes", () => {
  it("a failed text in a conversation that expired is offered once, by the tab that it belongs to", async () => {
    world = new World({ storageLag: 30 });
    const [one, other] = await two();
    world.api.refuseNext("POST /messages", "CHAT_UNAVAILABLE");
    one.chat.send("Failed");
    await world.advance(1000);
    expect(other.texts).toEqual(["Hello", "Failed (failed)"]);
    world.api.lead.over = "CONVERSATION_EXPIRED";
    other.chat.send("Anybody?");
    await world.advance(5000);
    expect(one.state.ended?.drafts).toEqual(["Failed"]);
    expect(other.state.ended?.drafts).toEqual(["Anybody?"]);
  });

  it("a text of a tab that crashed, in a conversation that expired: one of the others offers it", async () => {
    world = new World({ storageLag: 20 });
    const tabs = [...(await two()), open()];
    await world.advance(1000);
    const [one, other, third] = tabs as [Tab, Tab, Tab];
    world.isUp = false;
    third.chat.send("Left behind");
    await world.advance(100);
    third.close(true);
    world.isUp = true;
    world.api.end(world.api.lead, "CONVERSATION_EXPIRED");
    await world.advance(120_000);
    expect([one, other].flatMap(({ state }) => state.ended?.drafts ?? [])).toEqual(["Left behind"]);
  });

  it("a tab that slept does not send its first text into the next conversation, when another tab had sent it", async () => {
    // Another business was here: until the API answers for its secret, the first text waits
    const guest = await talking();
    guest.close();
    world.api.addBusiness(["wc_other"], [ORIGIN]);
    const [sleeper, other] = [open({ widgetKey: "wc_other" }), open({ widgetKey: "wc_other" })];
    world.isUp = false;
    sleeper.chat.send("Only once");
    await world.advance(100);
    sleeper.suspend();
    world.isUp = true;
    await world.advance(120_000);
    expect(other.texts).toEqual(["Only once"]);
    world.api.end(world.api.leads[1]!, "CONVERSATION_EXPIRED");
    await world.advance(1000);
    sleeper.resume();
    await world.advance(60_000);
    expect(world.api.leads).toHaveLength(2);
    expect(sleeper.state).toMatchObject({ phase: "welcome", items: [], ended: null });
  });

  it("two tabs find a text of a third one that crashed at the same moment: one of them sends it", async () => {
    // Neither reads at once what the other one writes
    world = new World({ storageLag: 20 });
    const [one, other] = await two();
    const third = open();
    await world.advance(1000);
    world.api.refuseNext("POST /messages", "SERVICE_UNAVAILABLE");
    third.chat.send("Left behind");
    await world.advance(100);
    third.close(true);
    // Slow enough for the other tab to get the lock before the answer is here
    world.latency = () => 200;
    await world.advance(60_000);
    expect(sendsPerMessage()).toEqual([1, 2]);
    for (const tab of [one, other]) expect(tab.texts).toEqual(["Hello", "Left behind"]);
  });

  it("leaves a text alone that waits as long as the API asked", async () => {
    const [one, other] = await two();
    const handle = world.api.handle.bind(world.api);
    world.api.handle = (request) => {
      if (!request.path.endsWith("/messages") || request.method !== "POST") return handle(request);
      world.api.handle = handle;
      world.api.refuseNext("POST /messages", "MESSAGE_RATE_LIMITED");
      const answer = structuredClone(handle(request));
      (answer.body as { payload: { retry_after: number } }).payload.retry_after = 90;
      return answer;
    };
    one.chat.send("Patience");
    await world.advance(100);
    const until = one.state.limitedUntil!;
    // Longer than another tab waits for one that says nothing
    expect(until - world.clock.time).toBeGreaterThan(30_000);
    await world.advance(until - world.clock.time - 100);
    expect(sendsPerMessage()).toEqual([1, 1]);
    await world.advance(5000);
    expect(sendsPerMessage()).toEqual([1, 2]);
    expect(other.texts).toEqual(["Hello", "Patience"]);
  });

  it("a refused first message goes into the conversation that began in the meantime", async () => {
    const [one, other] = [open(), open()];
    world.api.refuseNext("POST /conversations", "CHAT_UNAVAILABLE");
    const key = one.chat.send("Refused")!;
    await world.advance(1000);
    expect(one.texts).toEqual(["Refused (failed)"]);
    other.chat.send("Accepted");
    await world.advance(1000);
    one.chat.retry(key);
    await world.advance(1000);
    expect(world.api.count("POST /conversations")).toBe(2);
    expect(world.api.count("POST /messages")).toBe(1);
    for (const tab of [one, other]) expect(tab.texts).toEqual(["Accepted", "Refused"]);
  });

  it("an unsent text for one business is not offered in the chat of another (I1)", async () => {
    world.api.addBusiness(["wc_other"], [ORIGIN]);
    const one = await talking();
    const two = open();
    await world.advance(1000);
    world.isUp = false;
    one.chat.send("Private, for the first business");
    await world.advance(100);
    one.close(true);
    world.isUp = true;
    world.api.end(world.api.leads[0]!, "CONVERSATION_EXPIRED");
    await world.advance(1000);
    two.close();
    const other = open({ widgetKey: "wc_other" });
    await world.advance(60_000);
    const { ended } = other.state;
    other.chat.confirmNewChat();
    await world.advance(1000);
    const sent = world.api.leads.filter(({ business }) => business.keys.includes("wc_other"));
    expect({ ended, sent: sent.flatMap(({ messages }) => messages.map(({ text }) => text)) }).toEqual({
      ended: null,
      sent: [],
    });
  });

  it("joins the conversation when it starts", async () => {
    const [one, other] = [open(), open()];
    await world.advance(1000);
    one.chat.send("Hello");
    await world.advance(1000);
    expect(other.state).toMatchObject({ phase: "active", connection: "live" });
    expect(other.texts).toEqual(["Hello"]);
  });

  it("shows a text that is on its way, and does not send it", async () => {
    const [one, other] = await two();
    world.api.refuseNext("POST /messages", "SERVICE_UNAVAILABLE", 3);
    one.chat.send("Slow");
    await world.advance(2000);
    expect(other.texts).toEqual(["Hello", "Slow (sending)"]);
    await world.advance(20_000);
    expect(other.texts).toEqual(["Hello", "Slow"]);
    expect(world.api.count("POST /messages")).toBe(4);
    expect(world.api.lead.messages).toHaveLength(2);
  });

  it.each([
    ["closed", false, 1000],
    ["crashed", true, 31_000],
  ])("finishes what a tab left that %s", async (_, crashed, wait) => {
    const [one, other] = await two();
    world.api.refuseNext("POST /messages", "SERVICE_UNAVAILABLE", 3);
    one.chat.send("Unfinished");
    await world.advance(100);
    one.close(crashed);
    await world.advance(wait + 20_000);
    expect(other.texts).toEqual(["Hello", "Unfinished"]);
    expect(world.api.lead.messages).toHaveLength(2);
  });

  it("both come back online: each text goes out once", async () => {
    const [one, other] = await two();
    one.goOffline();
    other.goOffline();
    one.chat.send("one");
    other.chat.send("other");
    // Long enough for each to find the other's text abandoned
    const { ran } = world.clock;
    await world.advance(120_000);
    expect(world.clock.ran - ran).toBeLessThan(50);
    one.goOnline();
    other.goOnline();
    await world.advance(5000);
    expect(world.api.lead.messages).toHaveLength(3);
    expect(sendsPerMessage()).toEqual([1, 1, 1]);
    for (const tab of [one, other]) expect(tab.texts.sort()).toEqual(["Hello", "one", "other"]);
  });

  it("can retry or remove what failed in the other", async () => {
    const [one, other] = await two();
    world.api.refuseNext("POST /messages", "CHAT_UNAVAILABLE");
    const first = one.chat.send("first")!;
    await world.advance(1000);
    world.api.refuseNext("POST /messages", "VALIDATION_FAILED");
    const second = one.chat.send("second")!;
    await world.advance(1000);
    expect(other.texts).toEqual(["Hello", "first (failed)", "second (failed)"]);
    other.chat.retry(first);
    other.chat.discard(second);
    await world.advance(1000);
    for (const tab of [one, other]) expect(tab.texts).toEqual(["Hello", "first"]);
  });
});

describe("a reset in one tab", () => {
  it("wins over a first answer that the other tab hears before it hears of the reset", async () => {
    world = new World({ storageLag: 30 });
    const [one, other] = [open(), open()];
    // The answer comes back faster than the news of the reset
    world.latency = () => (world.api.leads.length ? 5 : 40);
    world.api.refuseNext("DELETE /conversation", "SERVICE_UNAVAILABLE");
    one.chat.send("Hello");
    while (!world.api.leads.length) await world.advance(1);
    // The answer is on its way to the one tab, and the reset in the other one
    const before = other.states.length;
    other.chat.reset();
    await world.advance(70);
    for (const { state } of [one, other]) expect(state).toMatchObject({ phase: "welcome", items: [] });
    await world.advance(5000);
    for (const { state } of [one, other]) {
      expect(state).toMatchObject({ phase: "welcome", items: [] });
      expect(state.ended?.drafts ?? []).toEqual([]);
    }
    for (const { phase } of other.states.slice(before)) expect(phase).toBe("welcome");
    expect([...world.storage]).toEqual([]);
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
  });

  it("leaves nothing behind when its changes reach the other tab one after the other", async () => {
    // The API confirms the reset before the other tab hears of it
    world = new World({ storageLag: 30, latency: () => 5 });
    // And no socket tells it
    world.socketsWork = false;
    const [one, other] = await two();
    one.chat.reset();
    await world.advance(5000);
    expect(other.state).toMatchObject({ phase: "welcome", items: [], ended: null });
    expect([...world.storage]).toEqual([]);
    // Each empties its message field
    for (const { state } of [one, other]) expect(state.resetCount).toBe(1);
  });

  it("is a reset also for a tab that slept until nothing was left of it", async () => {
    const [one, other] = await two();
    other.suspend();
    one.chat.reset();
    await world.advance(5000);
    expect([...world.storage]).toEqual([]);
    other.resume();
    await world.advance(1000);
    expect(other.state).toMatchObject({ phase: "welcome", items: [], resetCount: 1 });
  });

  it("or an expiry that one tab finds leaves nothing behind either", async () => {
    world = new World({ storageLag: 5 });
    const [one, other] = await two();
    world.api.lead.over = "CONVERSATION_EXPIRED";
    one.chat.send("Anybody?");
    await world.advance(5000);
    expect(other.state).toMatchObject({ phase: "welcome", items: [] });
    expect([...world.storage]).toEqual([]);
    // Nobody asked for it, so a draft stays
    for (const { state } of [one, other]) expect(state.resetCount).toBe(0);
  });

  it("clears the others, with what they had not sent", async () => {
    const [one, other] = await two();
    world.isUp = false;
    other.chat.send("Not sent");
    await world.advance(50);
    world.isUp = true;
    one.chat.reset();
    await world.advance(5000);
    expect(other.state).toMatchObject({ phase: "welcome", items: [], ended: null, connection: null });
    expect(world.api.lead.messages).toHaveLength(1);
    expect(other.socketsOpen).toBe(0);
    other.chat.send("A new start");
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(2);
    for (const tab of [one, other]) expect(tab.texts).toEqual(["A new start"]);
  });

  it("during a reply, with the other tab suspended: nothing of the old chat appears when it resumes", async () => {
    const [one, other] = await two();
    const old = world.api.lead;
    world.api.say(old, "Let me");
    other.suspend();
    world.api.say(old, "look that up");
    one.chat.reset();
    await world.advance(60_000);
    const before = other.states.length;
    other.resume();
    await world.advance(5000);
    const since = other.states.slice(before);
    expect(since.length).toBeGreaterThan(0);
    for (const state of since) expect(state).toMatchObject({ phase: "welcome", items: [], ended: null });
    expect(old.messages).toHaveLength(3);
  });

  it("a suspended tab whose send comes too late does not revive it", async () => {
    const [one, other] = await two();
    other.goOffline();
    other.chat.send("Queued");
    await world.advance(10);
    other.suspend();
    one.chat.reset();
    one.chat.send("New chat");
    await world.advance(5000);
    other.online = true;
    other.resume();
    await world.advance(5000);
    const [old, fresh] = world.api.leads;
    expect(old!.messages).toHaveLength(1);
    expect(fresh!.messages).toHaveLength(1);
    expect(other.texts).toEqual(["New chat"]);
  });
});

describe("read state", () => {
  it("a sound comes again once nobody looks: the watching window was hidden, closed, or crashed", async () => {
    for (const [leave, wait] of [
      [(tab: Tab) => tab.hide(), 100],
      [(tab: Tab) => tab.chat.minimise(), 100],
      [(tab: Tab) => tab.close(), 100],
      [(tab: Tab) => tab.chat.destroy(), 100],
      [(tab: Tab) => tab.close(true), 61_000],
    ] as const) {
      world = new World();
      const [watching, behind] = await two();
      behind.hide();
      await world.advance(120_000);
      world.api.say(world.api.lead, "Seen");
      await world.advance(100);
      expect(behind.alerts).toBe(0);
      leave(watching);
      await world.advance(wait);
      world.api.say(world.api.lead, "Unseen");
      await world.advance(100);
      expect(behind.alerts + watching.alerts).toBe(1);
    }
  });

  it("two windows show the chat, and one is hidden: no sound", async () => {
    const [one, other] = await two();
    one.hide();
    await world.advance(100);
    world.api.say(world.api.lead, "News");
    await world.advance(100);
    one.show();
    other.hide();
    await world.advance(100);
    world.api.say(world.api.lead, "More news");
    await world.advance(100);
    expect([one.alerts, other.alerts]).toEqual([0, 0]);
  });

  it("no sound while the Visitor looks at the chat in another window (L7, L8)", async () => {
    const watching = await talking();
    const behind = open();
    behind.hide();
    await world.advance(1000);
    world.api.say(world.api.lead, "News");
    await world.advance(1000);
    expect([watching.alerts, behind.alerts]).toEqual([0, 0]);
  });

  it("is shared: reading in one tab clears the number in the other", async () => {
    const [one, other] = await two();
    other.chat.minimise();
    const message = world.api.say(world.api.lead, "News");
    await world.advance(31_000);
    expect(other.state.unreadCount).toBe(1);
    one.chat.markViewed(message.id);
    await world.advance(100);
    expect(one.state.unreadCount).toBe(0);
    expect(other.state.unreadCount).toBe(0);
    expect(world.api.lead.receipts.visitor.read).toBe(message.id);
  });

  it("only one of the minimised tabs asks for it", async () => {
    const [one, other] = await two();
    one.chat.minimise();
    other.chat.minimise();
    await world.advance(1000);
    const asked = world.api.count("GET /unread");
    await world.advance(300_000);
    expect(world.api.count("GET /unread") - asked).toBe(10);
    world.api.say(world.api.lead, "News");
    await world.advance(31_000);
    expect(one.state.unreadCount).toBe(1);
    expect(other.state.unreadCount).toBe(1);
    expect(one.alerts + other.alerts).toBe(1);
  });

  it("an older acknowledgement moves nothing back", async () => {
    const [one, other] = await two();
    const first = world.api.say(world.api.lead, "first");
    const second = world.api.say(world.api.lead, "second");
    await world.advance(100);
    one.chat.markViewed(second.id);
    other.chat.markViewed(first.id);
    await world.advance(1000);
    other.chat.markViewed(first.id);
    await world.advance(1000);
    expect(world.api.lead.receipts.visitor.read).toBe(second.id);
    for (const tab of [one, other]) expect(tab.state.unreadCount).toBe(0);
  });
});

it("the badge keeps newer news from another tab when a slow poll returns", async () => {
  const one = world.tab();
  one.chat.open();
  one.chat.send("Hello");
  await world.advance(500);
  const two = world.tab();
  await world.advance(1);
  world.latency = () => 1000;
  await world.advance(20);
  world.latency = () => 10;
  world.api.say(world.api.lead, "Unread");
  await world.advance(500);
  expect(two.state.unreadCount).toBe(1);
  await world.advance(1000);
  expect(world.api.unread(world.api.lead)).toBe(1);
  expect(two.state.unreadCount).toBe(1);
  // The answer that came too late does not end the asking
  one.close();
  world.api.say(world.api.lead, "Later");
  await world.advance(61_000);
  expect(two.state.unreadCount).toBe(2);
});

it("another tab sends a waiting text only once the requested delay has passed", async () => {
  const first = await talking();
  const other = world.tab();
  world.api.refuseNext("POST /messages", "SERVICE_UNAVAILABLE_with_retry_after");
  first.chat.send("Wait");
  await world.advance(500);
  first.close();
  await world.advance(4000);
  expect(world.api.count("POST /messages")).toBe(1);
  await world.advance(1000);
  expect(world.api.count("POST /messages")).toBe(2);
  expect(other.state.items.at(-1)?.status).toBe("sent");
});
