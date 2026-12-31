// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { voiceProblem } from "../../../../src/webchat/media";
import { MediaTab } from "../../../webchat/media-world";
import { World } from "../../../webchat/world";

let world: World;
let me: MediaTab;
beforeEach(() => {
  world = new World();
  me = new MediaTab(world);
});
afterEach(() => {
  expect(world.api.violations).toEqual([]);
  expect(me.voice.open).toBe(0);
  // Only a preview has an address
  expect(me.urls.size).toBe(state().phase === "preview" ? 1 : 0);
});

const state = () => me.media.voice.getState();
const record = async (ms = 3000) => {
  await me.start();
  me.media.voice.start();
  await world.advance(ms);
};
const sent = () => world.api.lead.messages.filter(({ type }) => type === "audio");

describe("recording a voice note", () => {
  it("asks for the microphone only when the Visitor starts, and gives it back after", async () => {
    await me.start();
    await world.advance(10_000);
    expect(me.voice.asked).toBe(0);
    me.media.voice.start();
    expect(state()).toEqual({ phase: "asking" });
    await world.advance(3000);
    expect(me.voice.open).toBe(1);
    expect(state()).toMatchObject({ phase: "recording", startedAt: expect.any(Number) });
    const { startedAt, endsAt } = state() as { startedAt: number; endsAt: number };
    expect(endsAt - startedAt).toBe(300_000);
    me.media.voice.stop();
    me.media.voice.stop();
    await world.advance(10);
    expect(state()).toEqual({
      phase: "preview",
      url: expect.stringMatching(/^blob:/),
      durationMs: 3000,
      stoppedBy: "visitor",
    });
    expect(me.voice.asked).toBe(1);
  });

  it("sends it as a voice note, once", async () => {
    await record();
    me.media.voice.stop();
    await world.advance(10);
    const key = me.media.voice.send();
    expect(me.media.voice.send()).toBeNull();
    expect(me.uploads).toMatchObject([{ key, name: "voice-note.webm", kind: "audio", isVoice: true }]);
    expect(state()).toEqual({ phase: "idle" });
    await world.advance(10_000);
    expect(world.api.files.uploads).toMatchObject([{ type: "audio/webm" }]);
    expect(sent()).toMatchObject([{ audio: { voice: true, mime_type: "audio/webm" } }]);
  });

  it("nothing leaves the browser when it is discarded, in any phase", async () => {
    await me.start();
    me.voice.permission = null;
    me.media.voice.start();
    await world.advance(1000);
    me.media.voice.discard();
    expect(state()).toEqual({ phase: "idle" });
    // The Visitor answers the browser's question late: the microphone is not kept
    me.voice.answer("granted");
    await world.advance(1000);
    expect(state()).toEqual({ phase: "idle" });
    expect(me.voice.open).toBe(0);

    me.media.voice.start();
    await world.advance(1000);
    me.media.voice.discard();
    expect(me.voice.open).toBe(0);
    await world.advance(1000);
    expect(state()).toEqual({ phase: "idle" });

    me.media.voice.start();
    await world.advance(1000);
    me.media.voice.stop();
    await world.advance(10);
    me.media.voice.discard();
    await world.advance(10_000);
    expect(world.api.count("POST /uploads")).toBe(0);
  });

  it("stops at five minutes, and can still be sent", async () => {
    await record(299_000);
    expect(state().phase).toBe("recording");
    await world.advance(2000);
    expect(state()).toMatchObject({ phase: "preview", stoppedBy: "limit", durationMs: 300_000 });
    me.media.voice.send();
    await world.advance(10_000);
    expect(sent()).toHaveLength(1);
  });

  it("stops before 16 MB", async () => {
    me.voice.rate = 1024 * 1024;
    await record(13_000);
    expect(state().phase).toBe("recording");
    await world.advance(3000);
    expect(state()).toMatchObject({ phase: "preview", stoppedBy: "limit" });
    expect((state() as { durationMs: number }).durationMs).toBeLessThanOrEqual(15_000);
  });

  it("keeps what there is when the microphone goes away", async () => {
    await record();
    me.voice.events!.stopped();
    expect(state()).toMatchObject({ phase: "preview", stoppedBy: "microphone", durationMs: 3000 });
    // Its timer in the fake goes on
    me.media.voice.discard();
  });

  it("starts nothing new while one is there", async () => {
    await record();
    me.media.voice.start();
    me.media.voice.stop();
    await world.advance(10);
    const { url } = state() as { url: string };
    me.media.voice.start();
    expect(state()).toMatchObject({ phase: "preview", url });
    expect(me.voice.asked).toBe(1);
  });

  it("gives the microphone back when the recorder never says that it has stopped", async () => {
    await record();
    const { stopped } = me.voice.events!;
    me.voice.events!.stopped = () => {};
    me.media.voice.stop();
    await world.advance(5000);
    expect(me.voice.open).toBe(0);
    expect(state()).toMatchObject({ phase: "preview" });
    stopped();
    expect(state()).toMatchObject({ phase: "preview" });
  });
});

describe("the format", () => {
  it.each([
    [["audio/webm;codecs=opus", "audio/webm", "audio/mp4"], "audio/webm;codecs=opus", "voice-note.webm", "audio/webm"],
    [["audio/mp4"], "audio/mp4", "voice-note.m4a", "audio/mp4"],
    [["audio/ogg;codecs=opus"], "audio/ogg;codecs=opus", "voice-note.ogg", "audio/ogg"],
  ])("a browser with %j records %s", async (supported, recorded, name, type) => {
    me.voice.supported = supported;
    await record();
    expect(me.voice.recorderType).toBe(recorded);
    me.media.voice.stop();
    await world.advance(10);
    me.media.voice.send();
    await world.advance(10_000);
    expect(world.api.files.uploads).toMatchObject([{ name, type }]);
  });
});

describe("when it does not work", () => {
  it.each([
    ["NotAllowedError", "denied"],
    ["NotFoundError", "no-microphone"],
    ["NotReadableError", "failed"],
  ] as const)("%s: %s, and text goes on", async (permission, reason) => {
    me.voice.permission = permission;
    await record(100);
    expect(state()).toEqual({ phase: "refused", reason });
    me.tab.chat.send("I type instead");
    await world.advance(1000);
    expect(me.tab.texts).toContain("I type instead");
    // The Visitor allowed it in the browser's settings
    me.voice.permission = "granted";
    me.media.voice.start();
    await world.advance(1000);
    expect(state().phase).toBe("recording");
    me.media.voice.discard();
  });

  it("a browser that cannot record: says so without asking for the microphone", async () => {
    me.voice.supported = ["audio/flac"];
    await record(100);
    expect(state()).toEqual({ phase: "refused", reason: "unsupported" });
    expect(me.voice.asked).toBe(0);
  });

  it("a recorder that does not start gives the microphone back", async () => {
    me.voice.recorderThrows = true;
    await record(100);
    expect(state()).toEqual({ phase: "refused", reason: "failed" });
  });

  it("a recorder that breaks before it recorded anything gives the microphone back", async () => {
    await record(500);
    me.voice.events!.failed();
    expect(state()).toEqual({ phase: "refused", reason: "failed" });
    me.media.voice.discard();
    expect(state()).toEqual({ phase: "idle" });
  });

  it("each reason has a text of its own", () => {
    const reasons = ["denied", "no-microphone", "unsupported", "disabled", "failed"] as const;
    expect(new Set(reasons.map(voiceProblem)).size).toBe(reasons.length);
  });
});

describe("when it is not allowed", () => {
  it("before the first accepted text", async () => {
    me.tab.chat.open();
    await world.advance(1000);
    me.media.voice.start();
    expect(state()).toEqual({ phase: "refused", reason: "disabled" });
    expect(me.voice.asked).toBe(0);
  });

  it.each([{ voice: false }, { uploads: false }])("by the settings: %j", async (features) => {
    me = new MediaTab(world, { features });
    await record(100);
    expect(state()).toEqual({ phase: "refused", reason: "disabled" });
    expect(me.voice.asked).toBe(0);
  });

  it("closing the business stops a recording and keeps it for reopening", async () => {
    await record();
    world.api.business.isAvailable = false;
    me.tab.chat.checkAvailability();
    await world.advance(1000);
    expect(me.voice.open).toBe(0);
    expect(state().phase).toBe("preview");
    world.api.business.isAvailable = true;
    me.tab.chat.checkAvailability();
    await world.advance(1000);
    expect(me.media.voice.send()).not.toBeNull();
    await world.advance(10000);
    expect(sent()).toHaveLength(1);
  });

  it("uploads that are switched off end a recording", async () => {
    await record();
    world.api.business.takesUploads = false;
    me.tab.chat.checkAvailability();
    await world.advance(1000);
    expect(state()).toEqual({ phase: "refused", reason: "disabled" });
  });

  it("and keep a finished one, which goes when they are back", async () => {
    await record();
    me.media.voice.stop();
    world.api.business.takesUploads = false;
    me.tab.chat.checkAvailability();
    await world.advance(1000);
    expect(me.media.voice.send()).toBeNull();
    expect(state().phase).toBe("preview");
    world.api.business.takesUploads = true;
    me.tab.chat.checkAvailability();
    await world.advance(1000);
    expect(me.media.voice.send()).not.toBeNull();
    await world.advance(10_000);
    expect(sent()).toHaveLength(1);
  });
});

describe("when nobody looks at the chat", () => {
  it("minimising ends a recording and keeps it as a preview", async () => {
    await record();
    me.tab.chat.minimise();
    await world.advance(10);
    expect(me.voice.open).toBe(0);
    expect(state()).toMatchObject({ phase: "preview", durationMs: 3000 });
    await world.advance(10_000);
    me.tab.chat.open();
    await world.advance(1000);
    expect(me.media.voice.send()).not.toBeNull();
  });

  it("minimising before the Visitor allowed the microphone keeps it closed", async () => {
    me.voice.permission = null;
    await record(100);
    me.tab.chat.minimise();
    expect(state()).toEqual({ phase: "idle" });
    me.voice.answer("granted");
    await world.advance(1000);
    expect(me.voice.open).toBe(0);
  });

  it("a hidden tab goes on recording, also while the connection is lost", async () => {
    await record();
    me.tab.hide();
    world.api.disconnect(world.api.lead);
    await world.advance(20_000);
    expect(state().phase).toBe("recording");
    me.media.voice.discard();
  });

  it("a page that goes away gives the microphone back", async () => {
    await record();
    me.leave();
    await world.advance(10);
    expect(me.voice.open).toBe(0);
    expect(state().phase).toBe("preview");
  });
});

describe("the end of the conversation", () => {
  it.each([
    ["the question for permission", 0],
    ["a recording", 2000],
    ["a preview", 2000],
  ])("a reset during %s leaves nothing", async (what, ms) => {
    if (!ms) me.voice.permission = null;
    await record(ms);
    if (what === "a preview") me.media.voice.stop();
    await world.advance(10);
    me.tab.chat.reset();
    expect(state()).toEqual({ phase: "idle" });
    expect(me.voice.open).toBe(0);
    expect(me.urls.size).toBe(0);
    me.voice.answer("granted");
    await world.advance(5000);
    expect(state()).toEqual({ phase: "idle" });
  });

  it("nor does taking the chat away", async () => {
    await record();
    me.media.destroy();
    expect(me.voice.open).toBe(0);
  });
});

it("a late answer from before the first send leaves the recording running", async () => {
  const page = me;
  page.tab.chat.open();
  // Only the reply to GET /availability without a credential is slow.
  world.latency = () => 3000;
  await world.advance(11);
  world.latency = () => 10;
  page.tab.chat.send("Hello");
  await world.advance(500);
  page.media.voice.start();
  await world.advance(1000);
  expect(page.media.voice.getState().phase).toBe("recording");
  await world.advance(2000);
  expect(world.api.violations).toEqual([]);
  expect(page.media.voice.getState().phase).toBe("recording");
  page.media.destroy();
});
