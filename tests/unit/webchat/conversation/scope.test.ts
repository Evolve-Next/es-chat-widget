// @vitest-environment node
/** `scope` of contract 1.4.0: whose conversation this is, whatever the widget key. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readScope } from "../../../../src/webchat/contract/visitor";
import { examples } from "../../../webchat/fake-api";
import type { Tab } from "../../../webchat/world";
import { KEY, ORIGIN, STORED, World } from "../../../webchat/world";

const SCOPE = "biz_7Qm2x9Lk4T";
const NEW = "wc_new";
let world: World;
beforeEach(() => {
  world = new World();
  world.api.business.keys = [KEY, NEW];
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
  return tab;
};
/** The secrets that `key` brought to the API, without repetitions. */
const secretsWith = (key: string) => [
  ...new Set(
    world.api.requests
      .filter(({ headers }) => headers["x-widget-key"] === key)
      .flatMap(({ headers }) => headers.authorization?.replace("Bearer ", "") ?? []),
  ),
];
const other = (options = {}) => {
  world.api.addBusiness(["wc_other"], [ORIGIN]);
  return open({ widgetKey: "wc_other", ...options });
};

it("is read from the settings, and an API without it is fine", () => {
  const settings = examples<{ payload: unknown }>("settings");
  expect(readScope(settings.with_scope!.payload)).toBe(SCOPE);
  for (const [name, { payload }] of Object.entries(settings))
    if (name !== "with_scope") expect(readScope(payload)).toBeNull();
  for (const strange of [null, 41, {}, { scope: 41 }, { scope: "" }, { scope: "a:b" }]) {
    expect(readScope(strange)).toBeNull();
  }
});

describe("with a scope", () => {
  it("a new widget key goes straight on, with what was not sent", async () => {
    const tab = await talking({ scope: SCOPE });
    world.isUp = false;
    tab.chat.send("Unsent");
    await world.advance(50);
    world.isUp = true;
    tab.reload({ widgetKey: NEW });
    expect(tab.state).toMatchObject({ phase: "loading" });
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "Unsent"]);
    expect(world.api.leads).toHaveLength(1);
  });

  it("a secret of another business is never tried", async () => {
    await talking({ scope: SCOPE });
    const tab = other({ scope: "biz_other" });
    tab.chat.send("Hello, other");
    await world.advance(1000);
    expect(world.api.leads.map(({ business }) => business.keys)).toEqual([[KEY, NEW], ["wc_other"]]);
    expect(secretsWith("wc_other")).toEqual([world.api.leads[1]!.secret]);
  });

  it("a reset that did not finish is repeated with the new key, and only by the same business", async () => {
    const tab = await talking({ scope: SCOPE });
    const { secret } = world.api.lead;
    world.isUp = false;
    tab.chat.reset();
    await world.advance(100);
    tab.close();
    world.isUp = true;
    const theirs = other({ scope: "biz_other" });
    await world.advance(60_000);
    expect(world.api.count("DELETE /conversation")).toBe(0);
    expect(theirs.state.isResetIncomplete).toBe(false);
    world.api.business.keys = [NEW];
    open({ scope: SCOPE, widgetKey: NEW });
    await world.advance(1000);
    expect(secretsWith(NEW)).toEqual([secret]);
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
    expect(world.storage.size).toBe(0);
  });

  it("a text of another business is not offered", async () => {
    const tab = await talking({ scope: SCOPE });
    world.isUp = false;
    tab.chat.send("Private");
    await world.advance(100);
    tab.close();
    world.storage.delete(`${STORED}id:${SCOPE}`);
    world.isUp = true;
    const theirs = other({ scope: "biz_other" });
    await world.advance(60_000);
    expect(theirs.state.ended).toBeNull();
    const ours = open({ scope: SCOPE, widgetKey: NEW });
    await world.advance(1000);
    expect(ours.state.ended?.drafts).toEqual(["Private"]);
  });

  it("a secret from the time before the scope, under another key, is tried once and then kept by scope", async () => {
    (await talking()).close();
    const tab = open({ scope: SCOPE, widgetKey: NEW });
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello"]);
    expect(world.storage.has(`${STORED}id:${SCOPE}`)).toBe(true);
    expect(world.storage.has(`${STORED}id:${KEY}`)).toBe(false);
  });
});

describe("when the API begins to tell the scope", () => {
  it("what was stored by key goes on without a question, and then survives a new key", async () => {
    const tab = await talking();
    world.isUp = false;
    tab.chat.send("Unsent");
    await world.advance(50);
    tab.reload({ scope: SCOPE });
    expect(tab.state).toMatchObject({ phase: "loading" });
    expect([...world.storage.keys()].filter((key) => key.includes(":id:"))).toEqual([`${STORED}id:${SCOPE}`]);
    tab.reload({ widgetKey: NEW });
    world.isUp = true;
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "Unsent"]);
    expect(world.api.leads).toHaveLength(1);
  });

  it("a reset that did not finish gets the scope too", async () => {
    const tab = await talking();
    world.isUp = false;
    tab.chat.reset();
    await world.advance(50);
    tab.reload({ scope: SCOPE });
    world.isUp = true;
    tab.reload({ widgetKey: NEW });
    await world.advance(1000);
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
    expect(world.storage.size).toBe(0);
  });

  it("a full storage does not cost the conversation", async () => {
    const tab = await talking();
    world.isFull = true;
    tab.reload({ scope: SCOPE });
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello"]);
  });

  it.each([
    ["the older one writes last", true],
    ["the newer one writes last", false],
  ])("a tab that knows it and one that does not share the conversation (%s)", async (_, isOlderLast) => {
    const older = open();
    const newer = open({ scope: SCOPE });
    (isOlderLast ? newer : older).chat.send("one");
    await world.advance(1000);
    (isOlderLast ? older : newer).chat.send("two");
    await world.advance(1000);
    for (const tab of [older, newer]) expect(tab.texts).toEqual(["one", "two"]);
    expect(world.api.leads).toHaveLength(1);
    older.chat.reset();
    await world.advance(1000);
    expect(newer.state).toMatchObject({ phase: "welcome", items: [], ended: null });
    expect(world.storage.size).toBe(0);
  });

  it("an API that stops telling it changes nothing for this key", async () => {
    const tab = await talking({ scope: SCOPE });
    tab.reload({ scope: undefined });
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello"]);
    tab.reload({ scope: SCOPE, widgetKey: NEW });
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello"]);
  });
});

it("without a scope no key revokes a secret that another key stored", async () => {
  const tab = await talking();
  world.isUp = false;
  tab.chat.reset();
  await world.advance(50);
  tab.close();
  world.isUp = true;
  open({ widgetKey: NEW });
  await world.advance(60_000);
  expect(world.api.count("DELETE /conversation")).toBe(0);
});
