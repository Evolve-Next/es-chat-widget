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
