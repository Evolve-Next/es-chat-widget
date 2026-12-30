// @vitest-environment node
/** Proofs of the second re-check. Red on purpose where a finding is open. */
import { beforeEach, describe, expect, it } from "vitest";

import type { Tab } from "../../../webchat/world";
import { World } from "../../../webchat/world";

let world: World;
/** What the tabs read is off by this. As in a browser, timers that run already do not mind. */
let offset = 0;
beforeEach(() => {
  world = new World();
  offset = 0;
  world.clock.now = () => world.clock.time + offset;
});
const talking = async (): Promise<Tab> => {
  const tab = world.tab();
  tab.chat.open();
  tab.chat.send("Hello");
  await world.advance(1000);
  return tab;
};
const HOUR = 3_600_000;

describe("loops", () => {
  it("L1 the API refuses every cursor of events: asks with a growing wait", async () => {
    const tab = await talking();
    world.api.refuseNext("GET /events", "CURSOR_EXPIRED", 10_000);
    tab.chat.minimise();
    tab.chat.open();
    const before = world.api.requests.length;
    await world.advance(60_000);
    expect(world.api.requests.length - before).toBeLessThan(60);
  });
});

describe("clock set back an hour", () => {
  it("C1 the socket was lost before: connects when the network is back", async () => {
    const tab = await talking();
    tab.goOffline();
    await world.advance(5000);
    offset = -HOUR;
    tab.goOnline();
    await world.advance(120_000);
    expect(tab.state.connection).toBe("live");
  });
  it("C2 GET /unread failed before: the badge comes", async () => {
    const tab = await talking();
    tab.chat.minimise();
    world.isUp = false;
    await world.advance(31_000);
    world.isUp = true;
    offset = -HOUR;
    world.api.say(world.api.lead, "News");
    tab.hide();
    tab.show();
    await world.advance(120_000);
    expect(tab.state.unreadCount).toBe(1);
  });
  it("C3 a send got no answer before: goes out when the network is back", async () => {
    const tab = await talking();
    world.isUp = false;
    tab.chat.send("Later");
    await world.advance(120_000);
    expect(tab.texts).toContain("Later (failed)");
    tab.goOffline();
    world.isUp = true;
    offset = -HOUR;
    tab.goOnline();
    await world.advance(120_000);
    expect(tab.texts).toContain("Later");
  });
});

describe("unread", () => {
  it("U1 read and closed at once: what comes later is counted in full", async () => {
    const tab = await talking();
    let last = "";
    for (const text of ["One", "Two", "Three"]) last = world.api.say(world.api.lead, text).id;
    await world.advance(100);
    tab.chat.markViewed(last);
    tab.chat.minimise();
    await world.advance(1000);
    expect(world.api.lead.receipts.visitor.read).toBe(last);
    for (const text of ["Four", "Five", "Six"]) world.api.say(world.api.lead, text);
    await world.advance(65_000);
    expect(tab.state.unreadCount).toBe(3);
  });
  it("U1b read and closed at once: a later message shows at least a badge (no other test holds the lower limit)", async () => {
    const tab = await talking();
    const { id } = world.api.say(world.api.lead, "One");
    await world.advance(100);
    tab.chat.markViewed(id);
    tab.chat.minimise();
    await world.advance(1000);
    world.api.say(world.api.lead, "Two");
    await world.advance(65_000);
    expect(tab.state.unreadCount).toBe(1);
  });
  it("U2 a late answer to a send does not take the badge away", async () => {
    const tab = await talking();
    world.lose("response", "POST /messages", 3);
    tab.chat.send("Question");
    await world.advance(50);
    tab.chat.minimise();
    world.api.say(world.api.lead, "Answer");
    const seen: number[] = [];
    for (let i = 0; i < 700; i++) {
      await world.advance(100);
      seen.push(tab.state.unreadCount);
    }
    const first = seen.indexOf(1);
    expect(first).toBeGreaterThan(-1);
    expect(seen.slice(first)).not.toContain(0);
  });
  it("U3 an open hidden tab, a reload, another minimised tab: the badge stays", async () => {
    const one = await talking();
    const two = world.tab();
    await world.advance(100);
    one.hide();
    world.api.say(world.api.lead, "News");
    await world.advance(100);
    expect(two.state.unreadCount).toBe(1);
    one.reload();
    two.reload();
    await world.advance(65_000);
    expect(two.state.unreadCount).toBe(1);
    one.chat.open();
    await world.advance(65_000);
    one.chat.minimise();
    await world.advance(65_000);
    expect(two.state.unreadCount).toBe(1);
    expect(world.api.lead.receipts.visitor.read).toBeNull();
  });
  it("U4 only the read state is lost from storage", async () => {
    const tab = await talking();
    world.api.say(world.api.lead, "News");
    await world.advance(100);
    tab.chat.minimise();
    for (const key of [...world.storage.keys()]) if (key.includes(":seen:")) world.storage.delete(key);
    tab.reload();
    await world.advance(35_000);
    expect(tab.state.unreadCount).toBe(1);
  });
  it.each(["blocked", "full"] as const)("U5 storage %s", async (storage) => {
    const tab = world.tab({ storage });
    tab.chat.open();
    tab.chat.send("Hello");
    await world.advance(1000);
    tab.chat.minimise();
    world.api.say(world.api.lead, "News");
    await world.advance(35_000);
    expect(tab.state.unreadCount).toBe(1);
  });
});

describe("socket", () => {
  it("K1 back after a long outage: what was missed is there soon after `live`", async () => {
    const tab = await talking();
    world.isUp = false;
    world.api.disconnect(world.api.lead);
    await world.advance(200_000);
    world.api.say(world.api.lead, "Missed");
    world.isUp = true;
    let liveAt = 0;
    let shownAt = 0;
    for (let i = 0; i < 800 && !(liveAt && shownAt); i++) {
      await world.advance(100);
      if (!liveAt && tab.state.connection === "live") liveAt = world.clock.time;
      if (!shownAt && tab.texts.includes("Missed")) shownAt = world.clock.time;
    }
    expect(liveAt).toBeGreaterThan(0);
    expect(shownAt - liveAt).toBeLessThan(5000);
  });
  it("K3 typing is forgotten with the socket: the next one does not say it", async () => {
    const tab = await talking();
    tab.chat.typing(true);
    world.api.disconnect(world.api.lead);
    await world.advance(30_000);
    expect(tab.state.connection).toBe("live");
    expect(tab.frames.filter(({ event, socket }) => event === "typing.changed" && socket > 1)).toEqual([]);
  });
  // Every pair of events, at three distances, must end in one live socket with every message and receipt
  const events: Record<string, (tab: Tab) => void> = {
    minimise: (t) => t.chat.minimise(),
    open: (t) => t.chat.open(),
    hide: (t) => t.hide(),
    show: (t) => t.show(),
    offline: (t) => t.goOffline(),
    online: (t) => t.goOnline(),
    replaced: () => world.api.replace(world.api.lead),
    disconnect: () => world.api.disconnect(world.api.lead),
    busy: () => world.api.refuseNext("GET /conversation", "SERVICE_UNAVAILABLE", 1),
    cursor: () => world.api.expireCursors(),
    typing: (t) => t.chat.typing(true),
  };
  const names = Object.keys(events);
  it.each(names)("K2 %s, then any two others", async (first) => {
    const bad: string[] = [];
    for (const second of names)
      for (const third of names)
        for (const gap of [0, 15, 260]) {
          world = new World();
          const tab = await talking();
          for (const name of [first, second, third]) {
            events[name]!(tab);
            await world.advance(gap);
          }
          world.api.say(world.api.lead, "During");
          await world.advance(9000);
          tab.goOnline();
          tab.hide();
          tab.show();
          tab.chat.open();
          await world.advance(40_000);
          const { id } = world.api.say(world.api.lead, "After");
          await world.advance(200);
          tab.chat.markViewed(id);
          await world.advance(200);
          const ran = world.clock.ran;
          await world.advance(60_000);
          const isGood =
            tab.state.connection === "live" &&
            tab.socketsOpen === 1 &&
            tab.socketsMost === 1 &&
            tab.texts.join() === "Hello,During,After" &&
            world.api.lead.receipts.visitor.read === id &&
            world.clock.ran - ran < 60;
          if (!isGood) bad.push(`${first} ${second} ${third} ${gap}: ${tab.state.connection} ${tab.texts.join()}`);
        }
    expect(bad).toEqual([]);
  });
});
