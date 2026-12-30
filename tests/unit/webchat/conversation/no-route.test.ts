// @vitest-environment node
/** A 404 without a code: an API, or something before it, that does not have this one route. It is one failed call. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { examples } from "../../../webchat/fake-api";
import type { Tab } from "../../../webchat/world";
import { World } from "../../../webchat/world";

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => expect(world.api.violations).toEqual([]));

const talking = async (): Promise<Tab> => {
  const tab = world.tab();
  tab.chat.open();
  tab.chat.send("Hello");
  await world.advance(1000);
  return tab;
};
const READS = [
  "GET /conversation",
  "GET /messages",
  "GET /events",
  "GET /availability",
  "GET /unread",
  "socket",
] as const;
const phases = (tab: Tab) => new Set(tab.states.map(({ phase }) => phase));

describe("without the route", () => {
  it.each(READS)("%s: the open and the minimised chat stay, and it works once the route is there", async (route) => {
    const tab = await talking();
    const secret = tab.chat.secret();
    world.api.missing.add(route);
    tab.reload();
    await world.advance(40_000);
    tab.chat.open();
    await world.advance(120_000);
    tab.chat.minimise();
    await world.advance(120_000);
    tab.chat.open();
    await world.advance(120_000);
    expect(phases(tab)).not.toContain("hidden");
    expect(phases(tab)).not.toContain("welcome");
    expect(tab.states.every(({ ended }) => ended === null)).toBe(true);
    expect(tab.chat.secret()).toBe(secret);
    if (route !== "socket") {
      // No more often than after any other failure
      expect(world.api.count(route)).toBeLessThan(80);
    }
    world.api.missing.clear();
    world.api.say(world.api.lead, "There you are");
    await world.advance(40_000);
    expect(tab.texts).toEqual(["Hello", "There you are"]);
    expect(tab.state.connection).toBe("live");
  });

  it("GET /unread: asks every 30 seconds, not faster", async () => {
    world.api.missing.add("GET /unread");
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(300_000);
    expect(world.api.count("GET /unread")).toBeLessThanOrEqual(11);
    expect(world.api.count("GET /unread")).toBeGreaterThan(8);
    expect(tab.state.phase).toBe("active");
  });

  it.each([
    ["POST /conversations", "welcome"],
    ["POST /messages", "active"],
  ])("%s: the text stays, can be sent again, and is not sent without a pause", async (route, phase) => {
    const tab = route === "POST /messages" ? await talking() : world.tab();
    tab.chat.open();
    world.api.missing.add(route);
    tab.chat.send("Keep me");
    await world.advance(120_000);
    expect(tab.state).toMatchObject({ phase, ended: null });
    expect(tab.state.items.at(-1)).toMatchObject({ status: "failed", canRetry: true });
    expect(tab.texts.at(-1)).toBe("Keep me (failed)");
    const asked = world.api.count(route);
    expect(asked).toBeLessThanOrEqual(6);
    await world.advance(600_000);
    expect(world.api.count(route)).toBe(asked);
    world.api.missing.clear();
    tab.chat.retry(tab.state.items.at(-1)!.key);
    await world.advance(1000);
    expect(tab.texts.at(-1)).toBe("Keep me");
  });

  it("DELETE /conversation: the reset goes on until it is done", async () => {
    const tab = await talking();
    world.api.missing.add("DELETE /conversation");
    tab.chat.reset();
    await world.advance(300_000);
    expect(tab.state).toMatchObject({ phase: "welcome", isResetIncomplete: true });
    expect(world.api.count("DELETE /conversation")).toBeLessThan(20);
    world.api.missing.clear();
    await world.advance(40_000);
    expect(tab.state.isResetIncomplete).toBe(false);
    expect(world.api.lead.over).toBe("CONVERSATION_REVOKED");
  });
});

describe("with a code", () => {
  it.each(
    [...READS, "POST /messages"].flatMap((route) =>
      ["CHANNEL_DISABLED", "ORIGIN_NOT_ALLOWED"].map((code) => [route, code] as const),
    ),
  )("%s refused with %s hides the chat", async (route, code) => {
    const tab = await talking();
    tab.reload();
    await world.advance(100);
    if (route === "socket") {
      world.api.connect = () => examples("socket.connect_errors")[code]!;
    } else world.api.refuseNext(route, code, 50);
    if (route === "GET /unread") await world.advance(60_000);
    else tab.chat.open();
    await world.advance(1000);
    if (route === "POST /messages") tab.chat.send("Hidden?");
    await world.advance(1000);
    expect(tab.state.phase).toBe("hidden");
  });
});
