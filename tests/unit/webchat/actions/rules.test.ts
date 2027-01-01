// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import messages from "../../../../contract/webchat/v1/fixtures/visitor/messages.json";
import type { LocationShare } from "../../../../src/webchat/actions";
import { calendar, createLocation, locationProblem, mapsLink, safeLink } from "../../../../src/webchat/actions";
import { readMessage } from "../../../../src/webchat/contract/visitor";
import type { Question } from "../../../../src/webchat/conversation";
import { without } from "../../../webchat/fake-api";
import type { Tab } from "../../../webchat/world";
import { World } from "../../../webchat/world";

describe("links", () => {
  it.each([
    ["https://example.com/plans", "https://example.com/plans"],
    ["http://example.com", "http://example.com/"],
    ["HTTPS://EXAMPLE.com/A", "https://example.com/A"],
    ["mailto:sales@example.com", "mailto:sales@example.com"],
    ["tel:+919876543210", "tel:+919876543210"],
  ])("opens %s", (address, expected) => expect(safeLink(address)).toBe(expected));

  it.each([
    "javascript:alert(1)",
    " java\nscript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "blob:https://example.com/1",
    "file:///etc/passwd",
    "vbscript:x",
    "sms:123",
    "//example.com",
    "example.com",
    "",
  ])("never opens %j", (address) => expect(safeLink(address)).toBeNull());

  it("shows a place on the map, and only one that exists", () => {
    const { latitude, longitude } = messages.location.location;
    const link = mapsLink({ latitude, longitude })!;
    expect(link).toBe("https://www.google.com/maps/search/?api=1&query=28.6129%2C77.2295");
    expect(safeLink(link)).toBe(link);
    expect(mapsLink({ latitude: 0, longitude: -180 })).not.toBeNull();
    for (const [lat, lng] of [
      [91, 0],
      [0, 181],
      [NaN, 0],
      [0, Infinity],
    ] as const) {
      expect(mapsLink({ latitude: lat, longitude: lng })).toBeNull();
    }
  });
});

describe("the calendar", () => {
  type Dates = Extract<Question, { kind: "date_picker" }>;
  const question = (...dates: string[]): Dates => ({
    kind: "date_picker",
    timeZone: "Asia/Kolkata",
    dates: dates.map((date, index) => ({ id: `opt_${index}`, title: `Day ${date}`, date })),
  });
  const offered = (months: ReturnType<typeof calendar>) =>
    months.flatMap(({ days }) => days.filter(({ option }) => option).map(({ date }) => date));

  it("offers exactly the dates of the pinned prompt", () => {
    const { content } = readMessage(messages.date_picker)!;
    const [january, ...others] = calendar((content as { question: Dates }).question);
    expect(others).toEqual([]);
    expect(january).toMatchObject({ year: 2027, month: 1, firstWeekday: 5 });
    expect(january!.days).toHaveLength(31);
    expect(january!.days[6]).toEqual({
      date: "2027-01-07",
      day: 7,
      option: { id: "opt_a54e", title: "Thursday - 07/01/2027" },
    });
    expect(january!.days.filter(({ option }) => option)).toHaveLength(1);
  });

  it("shows only months with an offer, in order", () => {
    const months = calendar(question("2028-03-01", "2027-12-31", "2028-02-29"));
    expect(months.map(({ year, month, days }) => [year, month, days.length])).toEqual([
      [2027, 12, 31],
      [2028, 2, 29],
      [2028, 3, 31],
    ]);
    expect(offered(months)).toEqual(["2027-12-31", "2028-02-29", "2028-03-01"]);
  });

  it("drops days that do not exist and a second offer of the same day", () => {
    const months = calendar(question("2027-02-30", "soon", "2027-13-01", "2027-02-01", "2027-02-01"));
    expect(offered(months)).toEqual(["2027-02-01"]);
    expect(months[0]!.days[0]!.option!.id).toBe("opt_3");
    expect(calendar(question())).toEqual([]);
  });

  it("is the same wherever the Visitor is", () => {
    const { env } = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process;
    const before = env.TZ;
    const inZone = (zone: string) => {
      env.TZ = zone;
      return calendar(question("2027-01-01", "2027-03-31"));
    };
    const [west, east] = [inZone("Pacific/Pago_Pago"), inZone("Pacific/Kiritimati")];
    env.TZ = before;
    expect(west).toEqual(east);
    expect(offered(west)).toEqual(["2027-01-01", "2027-03-31"]);
  });
});

describe("sharing a location", () => {
  let world: World;
  let me: Tab;
  let asked: { found: PositionCallback; failed: PositionErrorCallback; options: PositionOptions }[];
  const geolocation: Pick<Geolocation, "getCurrentPosition"> = {
    getCurrentPosition: (found, failed, options) => void asked.push({ found, failed: failed!, options: options! }),
  };
  const create = (options: Partial<Parameters<typeof createLocation>[0]> = {}): LocationShare =>
    createLocation({ chat: me.chat, isEnabled: true, geolocation, ...options });
  const at = (latitude: number, longitude: number) =>
    asked.at(-1)!.found({ coords: { latitude, longitude } } as GeolocationPosition);
  const sent = () => world.api.lead.messages.filter(({ type }) => type === "location");

  beforeEach(async () => {
    world = new World();
    me = world.tab();
    asked = [];
    me.chat.open();
    me.chat.send("Hello");
    await world.advance(1000);
  });
  afterEach(() => expect(world.api.violations).toEqual([]));

  it("asks once and only when told to, shows it, and sends it when the Visitor confirms", async () => {
    const location = create();
    await world.advance(10_000);
    expect(asked).toEqual([]);
    location.ask();
    location.ask();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.options.maximumAge).toBe(0);
    expect(location.getState()).toEqual({ phase: "asking" });
    at(28.6129, 77.2295);
    expect(location.getState()).toEqual({
      phase: "preview",
      latitude: 28.6129,
      longitude: 77.2295,
      mapsUrl: "https://www.google.com/maps/search/?api=1&query=28.6129%2C77.2295",
    });
    await world.advance(10_000);
    expect(sent()).toEqual([]);
    expect(location.send({ name: " India Gate ", address: "New Delhi" })).not.toBeNull();
    expect(location.send()).toBeNull();
    await world.advance(1000);
    expect(sent()).toHaveLength(1);
    expect(without(sent()[0]!, "id", "created_at", "sender", "client_message_id")).toEqual({
      type: "location",
      location: messages.location.location,
    });
    expect(location.getState()).toEqual({ phase: "idle" });
  });

  it("sends no empty words, and no words that are too long", async () => {
    const location = create();
    location.ask();
    at(0, 0);
    expect(location.send({ name: "x".repeat(1001) })).toBeNull();
    expect(location.getState().phase).toBe("preview");
    location.send({ name: " " });
    await world.advance(1000);
    expect(sent()[0]!.location).toEqual({ latitude: 0, longitude: 0 });
  });

  it("a Visitor who gives up is not located afterwards", () => {
    const location = create();
    location.ask();
    location.discard();
    at(1, 2);
    expect(location.getState()).toEqual({ phase: "idle" });
    location.ask();
    expect(asked).toHaveLength(2);
  });

  it.each([
    [1, "denied"],
    [2, "failed"],
    [3, "failed"],
  ] as const)("error %i: %s, and text goes on", async (code, reason) => {
    const location = create();
    location.ask();
    asked[0]!.failed({ code } as GeolocationPositionError);
    expect(location.getState()).toEqual({ phase: "refused", reason });
    expect(locationProblem(reason)).toMatch(/type your address/);
    me.chat.send("I type instead");
    await world.advance(1000);
    expect(me.texts).toContain("I type instead");
  });

  it("is not possible in every browser, conversation and business", async () => {
    const unsupported = create({ geolocation: undefined });
    unsupported.ask();
    expect(unsupported.getState()).toEqual({ phase: "refused", reason: "unsupported" });
    const disabled = create({ isEnabled: false });
    disabled.ask();
    expect(disabled.getState()).toEqual({ phase: "refused", reason: "disabled" });
    const stranger = world.tab();
    me.chat.reset();
    await world.advance(1000);
    const early = createLocation({ chat: stranger.chat, isEnabled: true, geolocation });
    early.ask();
    expect(early.getState()).toEqual({ phase: "refused", reason: "disabled" });
    expect(asked).toEqual([]);
  });

  it("a reset forgets the place, also one that is still looked for", async () => {
    const location = create();
    location.ask();
    at(1, 2);
    me.chat.reset();
    expect(location.getState()).toEqual({ phase: "idle" });
    me.chat.send("A new chat");
    await world.advance(1000);
    location.ask();
    me.chat.reset();
    asked.at(-1)!.found({ coords: { latitude: 1, longitude: 2 } } as GeolocationPosition);
    expect(location.getState()).toEqual({ phase: "idle" });
    expect(world.api.leads.flatMap(({ messages: all }) => all).filter(({ type }) => type === "location")).toEqual([]);
  });
});
