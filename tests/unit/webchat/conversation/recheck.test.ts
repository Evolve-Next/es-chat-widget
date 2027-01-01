// @vitest-environment node
/**
 * Findings of the re-check of the engine, by their numbers. Two are accepted limits and have no test: a reload while the
 * "has ended" notice shows drops its texts (S6), and in a full storage another tab asks once for a chat that was just
 * reset (S10).
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { Tab } from "../../../webchat/world";
import { KEY, ORIGIN, World } from "../../../webchat/world";

const SCOPE = "biz_ours";
const NEW = "wc_new";
let world: World;
beforeEach(() => {
  world = new World();
  world.api.business.keys = [KEY, NEW];
});
const open = (options = {}): Tab => {
  const tab = world.tab(options);
  tab.chat.open();
  return tab;
};
const talking = async (options = {}): Promise<Tab> => {
  const tab = open(options);
  tab.chat.send("Hello");
  await world.advance(1000);
  return tab;
};
const drafts = (...tabs: Tab[]) => tabs.flatMap(({ state }) => state.ended?.drafts ?? []);

describe("clock set back", () => {
  it("S1 a minimised chat does not spin", async () => {
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(31_000);
    world.clock.time -= 120_000; // the device corrects its clock
    const before = world.clock.ran;
    tab.hide();
    tab.show();
    // the fake clock has 0 ms timers: count them for a while without letting it run for ever
    const run = world.advance(1);
    for (let i = 0; i < 300; i++) await new Promise((r) => setImmediate(r));
    const spins = world.clock.ran - before;
    world.clock.time += 200_000; // let the loop end
    await run;
    expect(spins).toBeLessThan(20);
  });

  it("S2 the text of a crashed tab is sent although the clock was an hour ahead", async () => {
    const one = await talking();
    world.isUp = false;
    one.chat.send("Left");
    await world.advance(100);
    one.close(true);
    world.isUp = true;
    world.clock.time -= 3_600_000;
    open();
    await world.advance(600_000);
    expect(world.api.lead.messages.map(({ text }) => (text as { body: string }).body)).toContain("Left");
  });
});

describe("scope", () => {
  it("S3 reset by a page with settings of before the scope, then a new key: still revoked", async () => {
    const named = await talking({ scope: SCOPE });
    named.close();
    const old = open(); // same key, cached settings answer without the scope
    await world.advance(1000);
    expect(old.state.phase).toBe("active");
    world.isUp = false;
    old.chat.reset();
    await world.advance(100);
    old.close();
    world.isUp = true;
    open({ scope: SCOPE, widgetKey: NEW });
    await world.advance(120_000);
    expect([...world.storage.keys()].filter((key) => key.includes("revoke"))).toEqual([]);
    expect(world.api.lead.over).toBeTruthy();
  });

  it("S4 a text that a page without the scope saved in a scoped conversation is offered under a new key", async () => {
    const named = await talking({ scope: SCOPE });
    named.close();
    const old = open();
    await world.advance(1000);
    world.isUp = false;
    old.chat.send("Unsent");
    await world.advance(100);
    old.close(true);
    world.isUp = true;
    world.api.end(world.api.lead, "CONVERSATION_EXPIRED");
    const next = open({ scope: SCOPE, widgetKey: NEW });
    await world.advance(120_000);
    expect(drafts(next)).toEqual(["Unsent"]);
  });
});

describe("texts", () => {
  it("S5 storage full when the conversation began, then cleared by the website: the waiting text comes back", async () => {
    const tab = open();
    world.isFull = true;
    tab.chat.send("Hello");
    await world.advance(1000);
    world.isFull = false;
    world.isUp = false;
    tab.chat.send("Unsent");
    await world.advance(100);
    world.clearStorage(tab);
    world.isUp = true;
    await world.advance(120_000);
    const sent = world.api.leads.flatMap(({ messages }) => messages.map(({ text }) => (text as { body: string }).body));
    expect([...drafts(tab), ...sent, ...tab.texts]).toContain("Unsent");
  });

  it("S7 no text of before a reset appears after it", async () => {
    const [one, other] = [await talking(), open()];
    await world.advance(1000);
    world.isUp = false;
    one.chat.send("Old");
    await world.advance(100);
    one.close(true);
    world.isUp = true;
    world.api.end(world.api.lead, "CONVERSATION_EXPIRED");
    await world.advance(100);
    other.chat.send("Anybody?");
    await world.advance(1000);
    expect(drafts(other)).toEqual(["Anybody?"]);
    other.chat.reset();
    other.chat.send("Fresh start");
    await world.advance(120_000);
    expect(other.state).toMatchObject({ phase: "active", ended: null });
  });

  it("S7 a reset leaves the text of another business on this website alone", async () => {
    world.api.addBusiness(["wc_guest"], [ORIGIN]);
    const [ours, theirs] = [await talking({ scope: SCOPE }), open({ scope: "biz_guest", widgetKey: "wc_guest" })];
    theirs.chat.send("Hello, guest");
    await world.advance(1000);
    world.isUp = false;
    theirs.chat.send("For the guest");
    await world.advance(100);
    theirs.close(true);
    world.isUp = true;
    world.api.end(world.api.leads[1]!, "CONVERSATION_EXPIRED");
    const next = open({ scope: "biz_guest", widgetKey: "wc_guest" });
    await world.advance(1000);
    next.close(true);
    ours.chat.reset();
    const again = open({ scope: "biz_guest", widgetKey: "wc_guest" });
    await world.advance(120_000);
    expect(drafts(ours, again)).toEqual(["For the guest"]);
  });
});

describe("notice", () => {
  it("S8 the notice beside the next chat of another tab can be left, and the text goes there", async () => {
    const [one, other] = [await talking(), open()];
    await world.advance(1000);
    world.api.end(world.api.lead, "CONVERSATION_EXPIRED");
    await world.advance(1000);
    expect(one.state.ended).toEqual({ reason: "expired", drafts: [] });
    expect(other.state.ended).toEqual({ reason: "expired", drafts: [] });
    one.chat.confirmNewChat();
    one.chat.send("Again");
    await world.advance(1000);
    expect(other.texts).toEqual(["Again"]);
    expect(other.state).toMatchObject({ phase: "active", ended: { drafts: [] } });
    expect(other.chat.send("Me too")).toBeNull();
    other.chat.confirmNewChat();
    await world.advance(1000);
    expect(other.state).toMatchObject({ phase: "active", ended: null });
    expect(one.texts).toEqual(["Again", "Me too"]);
    expect(world.api.leads).toHaveLength(2);
  });
  it("S9 a frozen tab that showed the chat also hears that it ended", async () => {
    const [one, other] = [await talking(), open()];
    await world.advance(1000);
    other.suspend();
    world.api.end(world.api.lead, "CONVERSATION_EXPIRED");
    await world.advance(60_000);
    expect(one.state.ended).not.toBeNull();
    other.resume();
    await world.advance(5000);
    expect(other.state.ended).not.toBeNull();
  });
});

describe("reset", () => {
  it("S12 after the website cleared its storage: the chat on the screen is still revoked", async () => {
    const tab = await talking();
    world.clearStorage(tab);
    expect(tab.texts).toEqual(["Hello"]);
    tab.chat.reset();
    await world.advance(60_000);
    expect(world.api.lead.over).toBeTruthy();
  });
});

describe("secret and reports", () => {
  it("S11 a late report on the old conversation, also by code, leaves the new one alone", async () => {
    const [one, other] = [await talking(), open()];
    await world.advance(500);
    const old = other.chat.secret()!;
    one.chat.reset();
    expect(other.chat.secret()).toBeNull();
    one.chat.send("New");
    await world.advance(2000);
    const fresh = other.chat.secret()!;
    expect(fresh).not.toBe(old);
    for (const verdict of ["expired", "revoked", "credential"] as const)
      other.chat.reportFailure({ ok: false, verdict, code: "X", retryAfterMs: 0, siteKey: null }, old);
    await world.advance(1000);
    expect(one.chat.secret()).toBe(fresh);
    expect(other.chat.secret()).toBe(fresh);
    expect(other.state).toMatchObject({ phase: "active", ended: null });
  });
});
