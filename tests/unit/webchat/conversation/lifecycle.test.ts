// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Tab } from "../../../webchat/world";
import { KEY, ORIGIN, STORED, World } from "../../../webchat/world";

const DAY = 86_400_000;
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
const shownTexts = (tab: Tab, from = 0) =>
  tab.states.slice(from).flatMap(({ items }) => items.map(({ content }) => (content as { text?: string }).text));
/** A tab with an open conversation: "Hello" from the Visitor, "Hi!" from the business. */
const talking = async (options = {}): Promise<Tab> => {
  const tab = world.tab(options);
  tab.chat.open();
  tab.chat.send("Hello");
  await world.advance(1000);
  world.api.say(world.api.lead, "Hi!");
  await world.advance(1000);
  expect(tab.texts).toEqual(["Hello", "Hi!"]);
  return tab;
};
const stored = () => [...world.storage.keys()].map((key) => key.replace(STORED, "").split(":")[0]);

describe("coming back", () => {
  it("a 401 that does not come from Web chat does not cost the Visitor the conversation (H15)", async () => {
    const tab = await talking();
    tab.reload();
    const { handle } = world.api;
    world.api.handle = () => ({ status: 401, body: { message: "proxy authentication" } });
    tab.chat.open();
    await world.advance(1000);
    world.api.handle = handle;
    await world.advance(60_000);
    expect(tab.texts).toEqual(["Hello", "Hi!"]);
  });

  it("a reload in the middle of a send: the next page sends it at once, although the browser ended the request", async () => {
    const before = await talking();
    // On its way, and it never arrives
    const { latency } = world;
    world.latency = () => 200;
    world.lose("request", "POST /messages");
    before.chat.send("Is it in stock?");
    await world.advance(100);
    world.latency = latency;
    before.close();
    // The old page has its last words before the next one starts
    await world.advance(0);
    const tab = open();
    await world.advance(1500);
    expect(tab.texts).toEqual(["Hello", "Hi!", "Is it in stock?"]);
    expect(world.api.leads[0]!.messages).toHaveLength(3);
  });

  it("another page and back again in the middle of a send: it goes out once", async () => {
    const tab = await talking();
    const { latency } = world;
    world.latency = () => 200;
    world.lose("request", "POST /messages");
    tab.chat.send("Is it in stock?");
    await world.advance(100);
    world.latency = latency;
    tab.suspend(true);
    await world.advance(5000);
    tab.resume();
    await world.advance(1500);
    expect(tab.texts).toEqual(["Hello", "Hi!", "Is it in stock?"]);
    expect(world.api.leads[0]!.messages).toHaveLength(3);
  });

  it("resumes after a reload, when the chat is opened", async () => {
    const tab = await talking();
    tab.reload();
    const opened = tab.socketsOpened;
    await world.advance(100);
    expect(tab.socketsOpened).toBe(opened);
    expect(tab.state).toMatchObject({ phase: "loading", items: [] });
    tab.chat.open();
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "active", connection: "live" });
    expect(tab.texts).toEqual(["Hello", "Hi!"]);
    tab.chat.send("Back again");
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(1);
  });

  it("day 1, a reply on day 25, back on day 40: the same Lead", async () => {
    const tab = await talking();
    tab.close();
    world.clock.skip(24 * DAY);
    world.api.say(world.api.lead, "Still interested?");
    world.clock.skip(15 * DAY);
    const later = world.tab();
    later.chat.open();
    await world.advance(1000);
    expect(later.texts).toEqual(["Hello", "Hi!", "Still interested?"]);
    later.chat.send("Yes");
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(1);
  });

  it("without that reply the conversation is over: welcome, and a send starts a new one", async () => {
    const tab = await talking();
    tab.close();
    world.clock.skip(39 * DAY);
    const later = world.tab();
    later.chat.open();
    await world.advance(1000);
    expect(later.state).toMatchObject({ phase: "welcome", items: [], ended: null });
    expect(world.storage.size).toBe(0);
    later.chat.send("Hello again");
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(2);
    expect(later.texts).toEqual(["Hello again"]);
  });

  it("keeps the credential while the API does not answer", async () => {
    const tab = await talking();
    tab.reload();
    world.isUp = false;
    tab.chat.open();
    await world.advance(300_000);
    expect(tab.state).toMatchObject({ phase: "loading", connection: "reconnecting" });
    expect(tab.socketsOpened).toBe(1);
    world.isUp = true;
    await world.advance(40_000);
    expect(tab.texts).toEqual(["Hello", "Hi!"]);
  });

  it("clears a credential that the API does not know, and does not lose the text", async () => {
    const tab = await talking();
    world.api.leads = [];
    tab.chat.send("Are you there?");
    await world.advance(1000);
    expect(tab.state).toMatchObject({
      phase: "welcome",
      items: [],
      ended: { reason: "revoked", drafts: ["Are you there?"] },
    });
    expect(world.storage.size).toBe(0);
  });

  it("repeats an unanswered first message before it believes that there is no conversation", async () => {
    const tab = world.tab();
    tab.chat.open();
    world.lose("request", "POST /conversations", 2);
    tab.chat.send("Hello");
    await world.advance(100);
    tab.reload();
    tab.chat.open();
    await world.advance(10_000);
    expect(tab.texts).toEqual(["Hello"]);
    expect(world.api.count("GET /conversation")).toBe(1);
    expect(world.api.requests.every(({ status }) => status < 400)).toBe(true);
  });

  it("finds a conversation whose first message was accepted, unheard, and then removed here", async () => {
    const tab = world.tab();
    tab.chat.open();
    world.lose("response", "POST /conversations", 6);
    const key = tab.chat.send("Hello")!;
    await world.advance(60_000);
    expect(tab.texts).toEqual(["Hello (failed)"]);
    tab.chat.discard(key);
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello"]);
  });
});

describe("older messages", () => {
  it("come in pages of 30, before what is there", async () => {
    const tab = await talking();
    for (let index = 0; index < 70; index++) world.api.say(world.api.lead, `m${index}`);
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toHaveLength(30);
    expect(tab.state).toMatchObject({ hasOlder: true, unreadCount: 71 });
    tab.chat.loadOlder();
    tab.chat.loadOlder();
    expect(tab.state.isLoadingOlder).toBe(true);
    await world.advance(100);
    expect(tab.texts).toHaveLength(60);
    tab.chat.loadOlder();
    await world.advance(100);
    expect(tab.texts).toEqual(["Hello", "Hi!", ...Array.from({ length: 70 }, (_, index) => `m${index}`)]);
    expect(tab.state).toMatchObject({ hasOlder: false, isLoadingOlder: false });
    tab.chat.loadOlder();
    expect(world.api.count("GET /messages")).toBe(4);
  });

  it("asking once brings some, also when many messages came while the chat was opening", async () => {
    for (let wait = 11; wait < 30; wait++) {
      const world = new World();
      const tab = world.tab();
      tab.chat.send("Hello");
      await world.advance(500);
      const lead = world.api.lead;
      for (let index = 0; index < 40; index++) world.api.say(lead, `before ${index}`);
      tab.reload();
      tab.chat.open();
      await world.advance(wait);
      for (let index = 0; index < 66; index++) world.api.say(lead, `meanwhile ${index}`);
      await world.advance(2000);
      while (tab.state.hasOlder) {
        const count = tab.texts.length;
        tab.chat.loadOlder();
        await world.advance(1000);
        expect(tab.texts.length, String(wait)).toBeGreaterThan(count);
      }
      expect(tab.texts, String(wait)).toHaveLength(107);
      expect(world.api.violations).toEqual([]);
    }
  });

  it("a failed page can be asked for again; a cursor that is too old reloads the history", async () => {
    const tab = await talking();
    for (let index = 0; index < 40; index++) world.api.say(world.api.lead, `m${index}`);
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    world.lose("request", "GET /messages");
    tab.chat.loadOlder();
    await world.advance(100);
    expect(tab.state).toMatchObject({ hasOlder: true, isLoadingOlder: false });
    world.api.expireCursors("messages");
    tab.chat.loadOlder();
    await world.advance(1000);
    expect(tab.texts).toHaveLength(30);
    tab.chat.loadOlder();
    await world.advance(100);
    expect(tab.texts).toHaveLength(42);
    expect(world.api.leads).toHaveLength(1);
  });

  it("a retry of a message that arrived long ago takes its old place, not the end", async () => {
    const tab = await talking();
    world.lose("response", "POST /messages", 6);
    tab.chat.send("Lost answer");
    // The socket brings no word of it either
    tab.chat.minimise();
    await world.advance(60_000);
    for (let index = 0; index < 40; index++) world.api.say(world.api.lead, `m${index}`);
    tab.reload();
    await world.advance(1000);
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toHaveLength(30);
    expect(tab.texts).not.toContain("Lost answer");
    tab.chat.loadOlder();
    await world.advance(100);
    expect(tab.texts.slice(0, 4)).toEqual(["Hello", "Hi!", "Lost answer", "m0"]);
  });
});

describe("a conversation that expired", () => {
  it("a cleared storage gives back a text that a closed page left, and that waits offline", async () => {
    const tab = await talking();
    const other = open();
    await world.advance(1000);
    for (const each of [tab, other]) each.goOffline();
    other.chat.send("Left behind");
    await world.advance(100);
    other.close(true);
    await world.advance(31_000);
    world.clearStorage(tab);
    await world.advance(30_000);
    expect(tab.state).toMatchObject({ phase: "welcome", ended: { drafts: ["Left behind"] } });
  });

  it("a storage that is cleared before there is a conversation gives back the first text", async () => {
    // Another business was here, so the API is asked first, and does not answer
    (await talking()).close();
    world.api.addBusiness(["wc_other"], [ORIGIN]);
    world.isUp = false;
    const tab = open({ widgetKey: "wc_other" });
    tab.chat.send("First words");
    await world.advance(100);
    world.clearStorage(tab);
    await world.advance(30_000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], ended: { drafts: ["First words"] } });
  });

  it("a conversation that began in a full storage, and a text that did not: cleared, it comes back", async () => {
    world.isFull = true;
    const tab = await talking();
    expect(tab.state.isMemoryOnly).toBe(true);
    world.isFull = false;
    world.isUp = false;
    tab.chat.send("Stored");
    await world.advance(100);
    world.clearStorage(tab);
    tab.show();
    await world.advance(5000);
    expect(tab.state).toMatchObject({ phase: "active", ended: { drafts: ["Stored"] } });
  });

  it.each([
    ["in this tab", true],
    ["in another tab", false],
  ])("a website that clears its storage %s: every unsent text comes back once, in its own tab", async (_, isHere) => {
    const [one, other] = [await talking(), open()];
    await world.advance(1000);
    world.isUp = false;
    one.chat.send("from one");
    other.chat.send("from other");
    // Long enough for the leases to run out on a text that nobody sends any more
    await world.advance(60_000);
    expect(one.texts).toContain("from one (failed)");
    world.clearStorage(isHere ? one : other);
    world.isUp = true;
    await world.advance(5000);
    one.show();
    other.show();
    await world.advance(5000);
    expect(one.state).toMatchObject({ phase: "welcome", ended: { drafts: ["from one"] } });
    expect(other.state).toMatchObject({ phase: "welcome", ended: { drafts: ["from other"] } });
    one.chat.confirmNewChat();
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(2);
  });

  it("a tab that slept does not offer again what another tab has offered or sent", async () => {
    const [one, other] = [await talking(), open()];
    await world.advance(1000);
    world.isUp = false;
    one.chat.send("Taken over");
    await world.advance(100);
    one.suspend();
    world.isUp = true;
    world.api.end(world.api.lead, "CONVERSATION_EXPIRED");
    await world.advance(120_000);
    expect(other.state.ended?.drafts).toEqual(["Taken over"]);
    one.resume();
    await world.advance(5000);
    // It showed the chat, so it says that it ended (S9), but not again the text
    expect(one.state.ended).toEqual({ reason: "expired", drafts: [] });
  });

  it("the website clears localStorage: the text under way is not lost without a word (I9)", async () => {
    const tab = await talking();
    world.isUp = false;
    tab.chat.send("Important");
    await world.advance(100);
    world.storage.clear();
    world.isUp = true;
    await world.advance(60_000);
    const isStored = world.api.leads.some(({ messages }) => JSON.stringify(messages).includes("Important"));
    const isGivenBack = tab.state.ended?.drafts.includes("Important") ?? false;
    const isShown = tab.texts.some((text) => text.startsWith("Important"));
    expect(isStored || isGivenBack || isShown).toBe(true);
  });

  it("while the tab was idle for 31 days: asks before the text starts a new chat", async () => {
    const tab = await talking();
    tab.goOffline();
    world.clock.skip(31 * DAY);
    tab.goOnline();
    const key = tab.chat.send("One more question");
    expect(key).not.toBeNull();
    await world.advance(60_000);
    expect(tab.state).toMatchObject({
      phase: "welcome",
      items: [],
      ended: { reason: "expired", drafts: ["One more question"] },
    });
    expect(world.api.leads).toHaveLength(1);
    expect(tab.chat.send("And another")).toBeNull();
    await world.advance(60_000);
    expect(world.api.leads).toHaveLength(1);

    tab.chat.confirmNewChat();
    await world.advance(1000);
    expect(tab.texts).toEqual(["One more question", "And another"]);
    expect(tab.state.ended).toBeNull();
    expect(world.api.leads).toHaveLength(2);
    expect(world.api.leads[1]!.secret).not.toBe(world.api.leads[0]!.secret);
    // New sends of the Visitor, not the old ones again
    expect(tab.state.items.map((item) => item.key)).not.toContain(key);
  });

  it("the Visitor may say no", async () => {
    const tab = await talking();
    world.api.refuseNext("POST /messages", "CONVERSATION_EXPIRED");
    tab.chat.send("One more question");
    await world.advance(1000);
    tab.chat.declineNewChat();
    await world.advance(60_000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], ended: null });
    expect(world.api.leads).toHaveLength(1);
  });

  it("found at the next visit: gives back the text that was never sent", async () => {
    const tab = await talking();
    world.isUp = false;
    tab.chat.send("Unsent");
    await world.advance(1000);
    tab.close();
    world.clock.skip(31 * DAY);
    world.isUp = true;
    const later = world.tab();
    later.chat.open();
    await world.advance(1000);
    expect(later.state.ended).toEqual({ reason: "expired", drafts: ["Unsent"] });
    expect(world.api.leads).toHaveLength(1);
    expect(world.storage.size).toBe(0);
  });

  it("each tab asks about its own text", async () => {
    const one = await talking();
    const two = world.tab();
    two.chat.open();
    await world.advance(1000);
    world.isUp = false;
    one.chat.send("from one");
    two.chat.send("from two");
    await world.advance(50);
    world.isUp = true;
    world.api.lead.over = "CONVERSATION_EXPIRED";
    await world.advance(5000);
    expect(one.state.ended?.drafts).toEqual(["from one"]);
    expect(two.state.ended?.drafts).toEqual(["from two"]);
    expect(world.storage.size).toBe(0);
  });

  it("a failing network alone never ends a conversation", async () => {
    const tab = await talking();
    world.isUp = false;
    world.api.disconnect(world.api.lead);
    tab.chat.send("Hello?");
    await world.advance(40 * 60_000);
    expect(tab.state).toMatchObject({ phase: "active", ended: null });
    expect(tab.texts).toEqual(["Hello", "Hi!", "Hello? (failed)"]);
  });
});

describe("start new chat", () => {
  it("destroy ends everything: no socket, no timer, no request, no word", async () => {
    const tab = await talking();
    const heard = tab.states.length;
    tab.chat.destroy();
    expect(tab.socketsOpen).toBe(0);
    const asked = world.api.requests.length;
    const { ran } = world.clock;
    world.api.say(world.api.lead, "Anybody there?");
    tab.hide();
    tab.show();
    tab.goOffline();
    tab.goOnline();
    await world.advance(300_000);
    expect(world.api.requests).toHaveLength(asked);
    // What was on its way when it ended
    expect(world.clock.ran - ran).toBeLessThan(5);
    expect(tab.states).toHaveLength(heard);
    expect(tab.socketsOpened).toBe(1);
  });

  it("a late answer to the trial of another key does not undo a reset (I11, H29)", async () => {
    (await talking()).close();
    world.api.business.keys = [KEY, "wc_new"];
    const late = open({ widgetKey: "wc_new" });
    await world.advance(15);
    late.suspend();
    const tab = open({ widgetKey: "wc_new" });
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "Hi!"]);
    world.api.refuseNext("DELETE /conversation", "SERVICE_UNAVAILABLE", 20);
    tab.chat.reset();
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "welcome", isResetIncomplete: true });
    const [a, b] = [tab.states.length, late.states.length];
    late.resume();
    await world.advance(3000);
    expect([...shownTexts(tab, a), ...shownTexts(late, b)]).toEqual([]);
  });

  it("a late answer to the trial of another key does not bring back a reset that the API has confirmed", async () => {
    (await talking()).close();
    world.api.business.keys = [KEY, "wc_new"];
    const late = open({ widgetKey: "wc_new" });
    await world.advance(15);
    late.suspend();
    const tab = open({ widgetKey: "wc_new" });
    await world.advance(1000);
    tab.chat.reset();
    await world.advance(1000);
    expect(world.storage.size).toBe(0);
    const [a, b] = [tab.states.length, late.states.length];
    late.resume();
    await world.advance(3000);
    expect([...tab.states.slice(a), ...late.states.slice(b)].filter(({ phase }) => phase !== "welcome")).toEqual([]);
    expect(world.storage.size).toBe(0);
  });

  it("a reset with full storage keeps the secret for the revocation (H29)", async () => {
    const tab = await talking();
    // The website filled what was left: only what is no longer than before can be written
    const { storage } = world;
    const size = () => [...storage].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
    const quota = size() + 10;
    const set = storage.set.bind(storage);
    storage.set = (key, value) => {
      const before = storage.has(key) ? key.length + storage.get(key)!.length : 0;
      if (size() - before + key.length + value.length > quota) throw new Error("QuotaExceededError");
      return set(key, value);
    };
    world.isUp = false;
    tab.chat.reset();
    await world.advance(100);
    tab.reload();
    world.isUp = true;
    await world.advance(60_000);
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
  });

  it("clears at once, revokes the secret, and the next send makes a new Lead", async () => {
    const tab = await talking();
    tab.chat.send("On its way");
    tab.chat.reset();
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], connection: null, ended: null, unreadCount: 0 });
    expect(stored()).toEqual(["revoke"]);
    await world.advance(5000);
    expect([...world.storage]).toEqual([]);
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], isResetIncomplete: false });
    expect(world.api.leads).toHaveLength(1);
    expect(tab.socketsOpen).toBe(0);

    tab.chat.send("Something new");
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(2);
    expect(tab.texts).toEqual(["Something new"]);
  });

  it("without a conversation there is nothing to revoke", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.reset();
    await world.advance(1000);
    expect(world.api.count("DELETE /conversation")).toBe(0);
    expect(world.storage.size).toBe(0);
  });

  it("offline: warns, keeps only the old secret for the revocation, and repeats it later", async () => {
    const tab = await talking();
    const { secret } = world.api.lead;
    tab.goOffline();
    tab.chat.send("Never sent");
    tab.chat.reset();
    await world.advance(60_000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], isResetIncomplete: true });
    expect(stored()).toEqual(["revoke"]);
    expect([...world.storage.values()]).toEqual([JSON.stringify(secret)]);

    tab.reload();
    tab.goOnline();
    tab.chat.open();
    await world.advance(5000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], isResetIncomplete: false });
    expect(world.storage.size).toBe(0);
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
    expect(world.api.lead.messages).toHaveLength(2);
    // Never used to resume
    const uses = world.api.requests.filter(({ headers }) => headers.authorization === `Bearer ${secret}`);
    expect(uses.at(-1)).toMatchObject({ method: "DELETE" });
  });

  it("a late revocation does not touch the conversation that follows", async () => {
    const tab = await talking();
    world.lose("request", "DELETE /conversation", 3);
    tab.chat.reset();
    tab.chat.send("New chat");
    await world.advance(3000);
    expect(tab.state).toMatchObject({ phase: "active", isResetIncomplete: true });
    await world.advance(20_000);
    expect(tab.state).toMatchObject({ phase: "active", isResetIncomplete: false });
    const [old, fresh] = world.api.leads;
    expect(old!.over).toBe("CONVERSATION_REVOKED");
    expect(fresh!.over).toBeNull();
    world.api.say(fresh!, "Welcome back");
    await world.advance(100);
    expect(tab.texts).toEqual(["New chat", "Welcome back"]);
  });

  it("says so when the API refuses the revocation, and drops it when the website lost its approval", async () => {
    const tab = await talking();
    world.api.refuseNext("DELETE /conversation", "WIDGET_UPDATE_REQUIRED");
    tab.chat.reset();
    await world.advance(60_000);
    expect(tab.state.isResetIncomplete).toBe(true);
    expect(world.api.count("DELETE /conversation")).toBe(1);
    world.api.business.origins = [];
    tab.reload();
    await world.advance(1000);
    expect(tab.state.isResetIncomplete).toBe(false);
    expect(world.storage.size).toBe(0);
  });

  it("before the first message was answered: the late start opens no Lead", async () => {
    const tab = world.tab();
    tab.chat.open();
    world.lose("request", "POST /conversations");
    tab.chat.send("Hello");
    await world.advance(100);
    tab.chat.reset();
    await world.advance(60_000);
    expect(world.api.leads).toEqual([]);
    expect(world.api.count("POST /conversations")).toBe(0);
    expect(world.api.count("DELETE /conversation")).toBe(1);
  });

  it("while the start is under way: its late answer brings nothing back", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("Hello");
    await world.advance(15);
    tab.chat.reset();
    await world.advance(60_000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [] });
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
    expect(world.storage.size).toBe(0);
  });

  it("works in memory too", async () => {
    const tab = await talking({ storage: "blocked" });
    tab.chat.reset();
    await world.advance(1000);
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
    expect(tab.state).toMatchObject({ phase: "welcome", items: [] });
  });
});

describe("revoked by the API", () => {
  it("while the history loads in the open chat: the Visitor is told", async () => {
    (await talking()).close();
    world.lose("response", "GET /messages", 20);
    const tab = open();
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "loading", items: [] });
    world.api.end(world.api.lead, "CONVERSATION_EXPIRED");
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "welcome", ended: { reason: "expired", drafts: [] } });
  });

  it.each([
    ["the chat is open", false],
    ["the chat was minimised", true],
  ])("right after the first message, before the history is here: the Visitor is told (%s)", async (_, isMinimised) => {
    world.lose("response", "GET /messages", 20);
    const tab = open();
    tab.chat.send("Hello");
    await world.advance(100);
    expect(tab.texts).toEqual(["Hello"]);
    if (isMinimised) tab.chat.minimise();
    world.api.end(world.api.lead, "CONVERSATION_REVOKED");
    await world.advance(31_000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], ended: { reason: "revoked", drafts: [] } });
  });

  it("found on opening, or before anybody opened the chat: a welcome without a word about it", async () => {
    const tab = await talking();
    for (const isOpened of [true, false]) {
      tab.reload();
      world.api.leads.at(-1)!.over = "CONVERSATION_EXPIRED";
      if (isOpened) tab.chat.open();
      await world.advance(60_000);
      expect(tab.state).toMatchObject({ phase: "welcome", items: [], ended: null });
      tab.chat.open();
      expect(tab.state.ended).toBeNull();
      tab.chat.send("Again");
      await world.advance(1000);
    }
  });

  it("found by one tab: the other one that shows the chat tells its Visitor too, with the reason", async () => {
    const [one, other, minimised] = [await talking(), open(), world.tab()];
    await world.advance(1000);
    // Only the answer to the one tab says so
    world.api.lead.over = "CONVERSATION_EXPIRED";
    one.chat.send("Anybody?");
    await world.advance(50);
    expect(one.state.ended).toEqual({ reason: "expired", drafts: ["Anybody?"] });
    expect(other.state).toMatchObject({ phase: "welcome", ended: { reason: "expired", drafts: [] } });
    expect(minimised.state).toMatchObject({ phase: "welcome", ended: null });
    await world.advance(1000);
    expect(world.storage.size).toBe(0);
  });

  it.each(["CONVERSATION_REVOKED", "CONVERSATION_EXPIRED"] as const)("%s over the socket", async (code) => {
    const tab = await talking();
    world.api.end(world.api.lead, code);
    await world.advance(60_000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], connection: null });
    // It was on the screen a moment ago, so the next text does not silently start a new chat
    expect(tab.state.ended).toEqual({ reason: code.split("_")[1]!.toLowerCase(), drafts: [] });
    expect(world.storage.size).toBe(0);
    expect(tab.socketsOpened).toBe(1);
  });

  it("a website removed and added again needs a fresh start", async () => {
    const tab = await talking();
    world.api.business.origins = [];
    world.api.signal(world.api.lead, { event: "conversation.revoked", data: { code: "ORIGIN_NOT_ALLOWED" } });
    world.api.disconnect(world.api.lead);
    await world.advance(1000);
    expect(tab.state.phase).toBe("hidden");
    world.api.lead.over = "CONVERSATION_REVOKED";
    world.api.business.origins = ["https://example.com"];
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], ended: null });
    tab.chat.send("Hello again");
    await world.advance(1000);
    expect(world.api.leads).toHaveLength(2);
  });
});

describe("a regenerated widget key", () => {
  it("the first text, written offline beside a chat with another business, survives a reload (I9)", async () => {
    (await talking()).close();
    world.api.addBusiness(["wc_other"], [ORIGIN]);
    const tab = world.tab({ widgetKey: "wc_other" });
    tab.goOffline();
    tab.chat.open();
    tab.chat.send("Written offline");
    await world.advance(5000);
    tab.reload();
    tab.goOnline();
    tab.chat.open();
    await world.advance(10_000);
    expect(tab.texts).toEqual(["Written offline"]);
  });

  const regenerate = () => (world.api.business.keys = ["wc_new"]);

  it("keeps the conversation of the business, with what was not sent", async () => {
    const tab = await talking();
    world.isUp = false;
    tab.chat.send("Unsent");
    await world.advance(50);
    tab.close();
    world.isUp = true;
    regenerate();
    const later = world.tab({ widgetKey: "wc_new" });
    later.chat.open();
    await world.advance(1000);
    expect(later.texts).toEqual(["Hello", "Hi!", "Unsent"]);
    expect(world.api.leads).toHaveLength(1);
    expect(world.storage.has(`${STORED}id:wc_7kP9mX2q`)).toBe(false);
    later.reload();
    later.chat.open();
    await world.advance(1000);
    expect(later.texts).toEqual(["Hello", "Hi!", "Unsent"]);
  });

  it("a tab that still has the old key keeps the conversation, with what it had not sent", async () => {
    const tab = await talking();
    world.api.business.keys = [KEY, "wc_new"];
    world.isUp = false;
    tab.chat.send("Unsent");
    await world.advance(50);
    world.isUp = true;
    const later = open({ widgetKey: "wc_new" });
    await world.advance(5000);
    for (const { texts, state } of [tab, later]) {
      expect(texts).toEqual(["Hello", "Hi!", "Unsent"]);
      expect(state.ended).toBeNull();
    }
    tab.chat.reset();
    await world.advance(1000);
    expect(later.state).toMatchObject({ phase: "welcome", items: [], ended: null });
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
    expect(world.storage.size).toBe(0);
  });

  it("a send right after opening waits for the answer, whether the conversation goes on", async () => {
    (await talking()).close();
    regenerate();
    world.lose("request", "GET /conversation", 2);
    const later = world.tab({ widgetKey: "wc_new" });
    later.chat.open();
    later.chat.send("Quick");
    await world.advance(10_000);
    expect(world.api.leads).toHaveLength(1);
    expect(later.texts).toEqual(["Hello", "Hi!", "Quick"]);
  });

  it("another business on the same website has its own conversation", async () => {
    const tab = await talking();
    world.api.addBusiness(["wc_other"], ["https://example.com"]);
    const other = world.tab({ widgetKey: "wc_other" });
    other.chat.open();
    await world.advance(1000);
    expect(other.state).toMatchObject({ phase: "welcome", items: [] });
    other.chat.send("Hello, other");
    await world.advance(1000);
    expect(world.api.leads.map(({ messages }) => messages.length)).toEqual([2, 1]);
    expect(tab.texts).toEqual(["Hello", "Hi!"]);
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "Hi!"]);
  });
});
