// @vitest-environment node
/** The life of the socket (`line.ts`): who ends it, who opens the next one, and what is said on it before it ends. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FakeMessage } from "../../../webchat/fake-api";
import type { Tab } from "../../../webchat/world";
import { World } from "../../../webchat/world";

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => {
  expect(world.api.violations).toEqual([]);
  expect(world.api.ignored).toEqual([]);
  for (const tab of world.tabs) {
    expect(tab.socketsMost).toBeLessThanOrEqual(1);
    expect(busiest(tab)).toBeLessThanOrEqual(20);
  }
});

/** The most events that a tab sent within 10 seconds on one socket. */
const busiest = ({ frames }: Tab) =>
  Math.max(
    0,
    ...frames.map(({ at, socket }) => {
      const isNear = (other: { at: number; socket: number }) =>
        other.socket === socket && other.at >= at && other.at < at + 10_000;
      return frames.filter(isNear).length;
    }),
  );
const talking = async (): Promise<Tab> => {
  const tab = world.tab();
  tab.chat.open();
  tab.chat.send("Hello");
  await world.advance(1000);
  return tab;
};
const say = async (text = "Hi"): Promise<FakeMessage> => {
  const message = world.api.say(world.api.lead, text);
  await world.advance(100);
  return message;
};
const connections = (tab: Tab) => new Set(tab.states.map(({ connection }) => connection));
const told = (tab: Tab, from = 0) =>
  tab.frames.slice(from).map(({ event, data }) => `${event.split(".")[1]} ${String(Object.values(data)[0])}`);

describe("after conversation.revoked", () => {
  it.each(["CONVERSATION_REVOKED", "CONVERSATION_EXPIRED"] as const)("%s: never connects again", async (code) => {
    const tab = await talking();
    world.api.end(world.api.lead, code);
    await world.advance(600_000);
    tab.hide();
    tab.show();
    tab.goOffline();
    tab.goOnline();
    tab.chat.minimise();
    tab.chat.open();
    await world.advance(600_000);
    expect(tab.socketsOpened).toBe(1);
    expect(tab.socketsOpen).toBe(0);
  });
});

describe("another tab took the place", () => {
  const replaced = async () => {
    const tab = await talking();
    tab.states = [];
    world.api.replace(world.api.lead);
    await world.advance(100);
    return tab;
  };

  it("asks for the events every five seconds, says nothing of it, and does not connect", async () => {
    const tab = await replaced();
    const before = world.api.count("GET /events");
    await say("One");
    await world.advance(5000);
    expect(tab.texts).toEqual(["Hello", "One"]);
    tab.goOffline();
    await world.advance(1000);
    tab.goOnline();
    await world.advance(600_000);
    expect([...connections(tab)]).toEqual(["polling"]);
    expect(tab.socketsOpened).toBe(1);
    expect(world.api.count("GET /events") - before).toBeGreaterThan(100);
    expect(world.api.count("GET /events") - before).toBeLessThan(130);
  });

  it("hears at once what came with the change of place", async () => {
    const tab = await talking();
    world.api.replace(world.api.lead);
    world.api.say(world.api.lead, "In between");
    await world.advance(100);
    expect(tab.texts).toEqual(["Hello", "In between"]);
  });

  it("does not ask while nobody sees the page", async () => {
    const tab = await talking();
    tab.hide();
    world.api.replace(world.api.lead);
    await world.advance(100);
    const before = world.api.count("GET /events");
    await world.advance(600_000);
    expect(world.api.count("GET /events")).toBe(before);
    expect(tab.socketsOpened).toBe(1);
  });

  it.each<[string, (tab: Tab) => void]>([
    ["the page is seen again", (tab) => (tab.hide(), tab.show())],
    ["the page is seen again, and then online", (tab) => (tab.hide(), tab.goOffline(), tab.show(), tab.goOnline())],
    ["the chat is opened again", (tab) => (tab.chat.minimise(), tab.chat.open())],
  ])("connects once when %s", async (_, comeBack) => {
    const tab = await replaced();
    await world.advance(20_000);
    comeBack(tab);
    await world.advance(100);
    expect(tab.state.connection).toBe("live");
    expect(tab.socketsOpened).toBe(2);
    world.api.replace(world.api.lead);
    await world.advance(600_000);
    expect(tab.socketsOpened).toBe(2);
  });

  it("the history is loaded anew meanwhile: still connects when the Visitor is back", async () => {
    const tab = await replaced();
    world.api.expireCursors();
    world.api.refuseNext("GET /conversation", "SERVICE_UNAVAILABLE", 2);
    await world.advance(5500);
    tab.hide();
    tab.show();
    await world.advance(60_000);
    expect(tab.state.connection).toBe("live");
    expect(tab.socketsOpened).toBe(2);
  });

  it("the network fails after the Visitor came back: the usual waits", async () => {
    const tab = await replaced();
    world.socketsWork = false;
    tab.hide();
    tab.show();
    await world.advance(10_000);
    expect(tab.socketsOpened).toBeGreaterThan(2);
    world.socketsWork = true;
    await world.advance(31_000);
    expect(tab.state.connection).toBe("live");
  });

  it("six tabs, all open and seen: they settle, and each gets every message", async () => {
    world = new World({ latency: () => 30 });
    const tabs = [await talking()];
    for (let index = 1; index < 6; index++) {
      const tab = world.tab();
      tab.chat.open();
      tabs.push(tab);
      await world.advance(index * 100);
    }
    await world.advance(1000);
    const texts = ["Hello"];
    for (let minute = 0; minute < 10; minute++) {
      const text = `Minute ${minute}`;
      texts.push(text);
      world.api.say(world.api.lead, text);
      await world.advance(6000);
      for (const tab of tabs) expect(tab.texts).toEqual(texts);
      await world.advance(54_000);
    }
    expect(tabs.map(({ socketsOpened }) => socketsOpened)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(tabs.map(({ state }) => state.connection)).toEqual(["polling", "live", "live", "live", "live", "live"]);
    // The first one comes back, once, and the next oldest makes room
    tabs[0]!.hide();
    tabs[0]!.show();
    await world.advance(600_000);
    expect(tabs.map(({ state }) => state.connection)).toEqual(["live", "polling", "live", "live", "live", "live"]);
    expect(tabs.reduce((sum, { socketsOpened }) => sum + socketsOpened, 0)).toBe(7);
  });
});

describe("no more than the API listens to", () => {
  it("a long stream of messages that are read one by one: below the limit, and the last word is right", async () => {
    const tab = await talking();
    for (let index = 0; index < 100; index++) {
      const { id } = world.api.say(world.api.lead, `${index}`);
      await world.advance(150);
      tab.chat.markViewed(id);
      tab.chat.typing(index % 2 === 0);
    }
    await world.advance(15_000);
    const last = world.api.lead.messages.at(-1)!.id;
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: last, read: last });
  });

  it("the last words find room right after such a stream", async () => {
    const tab = await talking();
    let last = "";
    for (let index = 0; index < 30; index++) {
      last = world.api.say(world.api.lead, `${index}`).id;
      await world.advance(50);
      tab.chat.markViewed(last);
    }
    tab.chat.minimise();
    await world.advance(1000);
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: last, read: last });
    expect(world.api.lead.heartbeats.at(-1)).toMatchObject({ chat_open: false });
  });

  it("a receipt that the API ignored is told again, and one that it knows is not", async () => {
    const tab = await talking();
    world.api.isDeaf = true;
    const { id } = await say();
    tab.chat.markViewed(id);
    await world.advance(5000);
    expect(world.api.lead.receipts.visitor.read).toBeNull();
    world.api.isDeaf = false;
    await world.advance(30_000);
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: id, read: id });
    const said = tab.frames.length;
    await world.advance(120_000);
    expect(told(tab, said)).toEqual(Array(4).fill("heartbeat true"));
  });

  it("looking away and back a hundred times", async () => {
    const tab = await talking();
    for (let index = 0; index < 100; index++) {
      tab.hide();
      await world.advance(50);
      tab.show();
      await world.advance(50);
    }
    expect(world.api.lead.heartbeats.length).toBeLessThan(4);
  });
});

describe("minimised", () => {
  it("says what was read, that nobody writes and that the chat is closed, and then ends the socket", async () => {
    const tab = await talking();
    const { id } = await say();
    tab.chat.typing(true);
    tab.chat.markViewed(id);
    const from = tab.frames.length;
    tab.chat.minimise();
    expect(tab.state.connection).toBeNull();
    expect(told(tab, from)).toEqual(["changed false", "heartbeat false"]);
    expect(world.api.lead.sockets.size).toBe(1);
    await world.advance(240);
    expect(tab.socketsOpen).toBe(1);
    await world.advance(100);
    expect(tab.socketsOpen).toBe(0);
    expect(world.api.lead.sockets.size).toBe(0);
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: id, read: id });
    expect(world.api.lead.heartbeats.at(-1)).toMatchObject({ chat_open: false, visible: true });
    await world.advance(600_000);
    expect(tab.socketsOpened).toBe(1);
  });

  it("opened again during the wait: the same socket goes on, and the old end does not come", async () => {
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(200);
    tab.chat.open();
    expect(tab.state.connection).toBe("live");
    await world.advance(5000);
    expect(tab.socketsOpened).toBe(1);
    expect(tab.socketsOpen).toBe(1);
    expect(world.api.lead.heartbeats.map(({ chat_open: isOpen }) => isOpen)).toEqual([true, false, true]);
    await say("Still there");
    expect(tab.texts).toEqual(["Hello", "Still there"]);
    await world.advance(30_000);
    expect(world.api.lead.heartbeats).toHaveLength(4);
  });

  it("what came during the wait is there when the chat is opened again", async () => {
    const tab = await talking();
    tab.chat.minimise();
    await say("Between");
    tab.chat.open();
    await world.advance(100);
    expect(tab.texts).toEqual(["Hello", "Between"]);
    expect(tab.state.unreadCount).toBe(1);
  });

  it.each([10, 100, 300])("opened and minimised quickly, every %i ms, many times", async (ms) => {
    const tab = await talking();
    for (let index = 0; index < 40; index++) {
      tab.chat.minimise();
      await world.advance(ms);
      tab.chat.open();
      await world.advance(ms);
    }
    await world.advance(20_000);
    expect(world.api.lead.heartbeats.at(-1)).toMatchObject({ chat_open: true });
    expect(tab.state.connection).toBe("live");
    tab.chat.minimise();
    await world.advance(1000);
    expect(world.api.lead.heartbeats.at(-1)).toMatchObject({ chat_open: false });
    expect(world.api.lead.sockets.size).toBe(0);
  });

  it("at the moment a message comes in: it is delivered, and not read", async () => {
    const tab = await talking();
    const { id } = world.api.say(world.api.lead, "Just now");
    await world.advance(10);
    expect(tab.texts).toContain("Just now");
    tab.chat.minimise();
    tab.chat.markViewed(id);
    await world.advance(1000);
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: id, read: null });
    expect(tab.state.unreadCount).toBe(1);
  });

  it.each<[string, (tab: Tab) => void]>([
    ["a reset", (tab) => tab.chat.reset()],
    ["conversation.revoked", () => world.api.end(world.api.lead, "CONVERSATION_EXPIRED")],
    [
      "Web chat switched off",
      () => world.api.signal(world.api.lead, { event: "conversation.revoked", data: { code: "CHANNEL_DISABLED" } }),
    ],
  ])("%s during the wait: ends at once, without another word", async (_, end) => {
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(50);
    const from = tab.frames.length;
    end(tab);
    await world.advance(15);
    expect(tab.socketsOpen).toBe(0);
    await world.advance(600_000);
    expect(tab.frames).toHaveLength(from);
    expect(tab.socketsOpened).toBe(1);
  });

  it("a reset of the open chat waits for nothing", async () => {
    const tab = await talking();
    const from = tab.frames.length;
    tab.chat.typing(true);
    tab.chat.reset();
    expect(tab.socketsOpen).toBe(0);
    await world.advance(15);
    expect(world.api.count("DELETE /conversation")).toBe(1);
    expect(tab.frames).toHaveLength(from + 1);
  });

  it("the socket was not ready: says nothing, and is gone at once", async () => {
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(1000);
    tab.chat.open();
    await world.advance(25);
    expect(tab.socketsOpen).toBe(1);
    const from = tab.frames.length;
    tab.chat.minimise();
    expect(tab.socketsOpen).toBe(0);
    await world.advance(600_000);
    expect(tab.frames).toHaveLength(from);
    expect(tab.socketsOpened).toBe(2);
  });

  it.each([
    ["broke", () => world.api.disconnect(world.api.lead)],
    ["went to another tab", () => world.api.replace(world.api.lead)],
  ])("the socket %s during the wait: no other one until the chat is opened", async (_, end) => {
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(100);
    end();
    await world.advance(600_000);
    expect(tab.socketsOpen).toBe(0);
    expect(tab.socketsOpened).toBe(1);
    tab.chat.open();
    await world.advance(100);
    expect(tab.state.connection).toBe("live");
  });
});

describe("what was read, and never told", () => {
  /** Read without a socket, so that the API cannot know. */
  const readUntold = async () => {
    const tab = await talking();
    world.socketsWork = false;
    world.api.disconnect(world.api.lead);
    await world.advance(20_000);
    world.api.say(world.api.lead, "One");
    const { id } = world.api.say(world.api.lead, "Two");
    await world.advance(6000);
    tab.chat.markViewed(id);
    world.socketsWork = true;
    return { tab, id };
  };

  it.each<[string, (tab: Tab) => void]>([
    ["minimised", (tab) => tab.chat.minimise()],
    ["after a reload", (tab) => tab.reload()],
    ["after a crash", (tab) => (tab.close(true), tab.reload())],
  ])("%s: does not count as unread, a new message does, and it is told on opening", async (_, act) => {
    const { tab, id } = await readUntold();
    act(tab);
    await world.advance(40_000);
    expect(world.api.count("GET /unread")).toBeGreaterThan(0);
    expect(tab.state.unreadCount).toBe(0);
    expect(tab.alerts).toBe(0);
    world.api.say(world.api.lead, "Three");
    await world.advance(31_000);
    expect(tab.state.unreadCount).toBe(1);
    expect(tab.alerts).toBe(1);
    world.api.say(world.api.lead, "Four");
    await world.advance(31_000);
    expect(tab.state.unreadCount).toBe(2);
    tab.chat.open();
    await world.advance(1000);
    expect(world.api.lead.receipts.visitor.read).toBe(id);
    expect(tab.state.unreadCount).toBe(2);
  });

  it("the Visitor wrote last: the same", async () => {
    const { tab } = await readUntold();
    tab.chat.send("Thanks");
    await world.advance(6000);
    tab.chat.minimise();
    tab.reload();
    await world.advance(40_000);
    expect(tab.state.unreadCount).toBe(0);
  });
});
