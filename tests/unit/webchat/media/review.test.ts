// @vitest-environment node
/** What the independent review of the files, voice notes and actions found. The letters are its own. */
import { beforeEach, describe, expect, it } from "vitest";

import messages from "../../../../contract/webchat/v1/fixtures/visitor/messages.json";
import { createActions, createLocation, visibleItems } from "../../../../src/webchat/actions";
import { Observable } from "../../../../src/webchat/media/observable";
import { without } from "../../../webchat/fake-api";
import { MediaTab, pdf } from "../../../webchat/media-world";
import { World } from "../../../webchat/world";

let world: World;
let me: MediaTab;
beforeEach(() => {
  world = new World();
  me = new MediaTab(world);
});
const ask = async (name: "buttons" | "text") => {
  const { id } = world.api.say(world.api.lead, without(messages[name], "id", "sender", "created_at"));
  await world.advance(100);
  return id;
};

/** Another tab resets and starts a new conversation while this one has not heard of it yet. */
const replacedElsewhere = async () => {
  const other = world.tab();
  other.chat.open();
  await world.advance(1000);
  me.tab.suspend();
  other.chat.reset();
  other.chat.send("A new chat");
  await world.advance(1000);
  expect(world.api.leads).toHaveLength(2);
};

describe("A: something of the old conversation in the new one", () => {
  it("A1 a confirmed location", async () => {
    await me.start();
    const location = createLocation({
      chat: me.tab.chat,
      isEnabled: true,
      geolocation: { getCurrentPosition: (found) => found({ coords: { latitude: 1, longitude: 2 } } as never) },
    });
    location.ask();
    await replacedElsewhere();
    location.send();
    me.tab.resume();
    await world.advance(5000);
    expect(world.api.leads[1]!.messages.map(({ type }) => type)).toEqual(["text"]);
  });

  it("A2 a voice note", async () => {
    await me.start();
    me.media.voice.start();
    await world.advance(3000);
    me.media.voice.stop();
    await world.advance(10);
    expect(me.media.voice.getState().phase).toBe("preview");
    await replacedElsewhere();
    expect(me.media.voice.send()).toBeNull();
    expect(me.uploads).toEqual([]);
  });
});

describe("B: after destroy", () => {
  it("B1 the microphone cannot be opened again", async () => {
    await me.start();
    me.media.destroy();
    me.media.voice.start();
    await world.advance(2000);
    expect(me.voice.open).toBe(0);
  });
  it("B2 nothing can be uploaded", async () => {
    await me.start();
    me.media.destroy();
    expect(me.media.uploads.add([{ file: pdf("a.pdf") }]).keys).toEqual([]);
    await world.advance(10_000);
    expect(world.api.count("POST /uploads")).toBe(0);
  });
  it("B3 the places of transfers under way are given back", async () => {
    await me.start();
    me.media.uploads.add([{ file: pdf("1.pdf") }, { file: pdf("2.pdf") }]);
    await world.advance(45);
    me.media.destroy();
    await world.advance(30_000);
    expect(world.api.files.reserved).toEqual([]);
  });
});

it("C a Visitor who opens the next page during two transfers can send a file there", async () => {
  await me.start();
  me.stalls = true;
  me.media.uploads.add([{ file: pdf("1.pdf") }, { file: pdf("2.pdf") }]);
  await world.advance(1000);
  me.media.destroy();
  me.tab.chat.destroy();
  me.tab.close();
  const next = new MediaTab(world);
  next.tab.chat.open();
  await world.advance(2000);
  next.media.uploads.add([{ file: pdf("3.pdf") }]);
  await world.advance(240_000);
  expect(next.uploads.map(({ name, state, failure }) => `${name} ${failure ?? state}`)).toEqual([]);
});

describe("D: reactions", () => {
  it("D1 a change right after the acknowledgement goes out at once, also before the event is here", async () => {
    await me.start();
    const actions = createActions(me.tab.chat);
    const id = await ask("text");
    world.socketsWork = false;
    world.api.disconnect(world.api.lead);
    // Without a socket: the next page of events is seconds away
    await world.advance(20_000);
    actions.react(id, "👍");
    await world.advance(50);
    actions.react(id, "👍");
    await world.advance(100);
    // The Visitor closes the chat, so nothing more is polled
    me.tab.chat.minimise();
    await world.advance(120_000);
    const message = world.api.lead.messages.find((candidate) => candidate.id === id)!;
    expect(message.reactions ?? []).toEqual([]);
  });

  it("D2 one that could not be sent is not dropped without a word", async () => {
    await me.start();
    const actions = createActions(me.tab.chat);
    const id = await ask("text");
    world.lose("request", "POST /messages", 6);
    actions.react(id, "👍");
    await world.advance(60_000);
    const item = me.tab.state.items.find((candidate) => candidate.id === id)!;
    expect({
      own: actions.reaction(item),
      failed: me.tab.state.items.some(({ status }) => status === "failed"),
    }).not.toEqual({ own: null, failed: false });
  });
});

it("E a choice that failed does not stay as a failed line once another tab answered the prompt", async () => {
  await me.start();
  const actions = createActions(me.tab.chat);
  const other = world.tab();
  const theirs = createActions(other.chat);
  other.chat.open();
  await world.advance(1000);
  const id = await ask("buttons");
  world.lose("request", "POST /messages", 6);
  actions.choose(id, "opt_72ad");
  await world.advance(60_000);
  theirs.choose(id, "opt_89ca");
  await world.advance(2000);
  const prompt = me.tab.state.items.find((candidate) => candidate.id === id)!;
  expect(actions.choice(prompt)).toMatchObject({ state: "answered", selectedOptionId: "opt_89ca" });
  expect(visibleItems(me.tab.state).filter(({ status }) => status === "failed")).toEqual([]);
});

describe("F: voice", () => {
  it("F1 a recorder that breaks after minutes keeps what was recorded", async () => {
    await me.start();
    me.media.voice.start();
    await world.advance(120_000);
    me.voice.events!.failed();
    expect(me.media.voice.getState().phase).toBe("preview");
  });
  it("F2 a recording is never longer than five minutes, also when timers were late", async () => {
    await me.start();
    me.media.voice.start();
    await world.advance(1000);
    // A hidden tab: the browser holds timers back, and the recorder goes on
    const { data } = me.voice.events!;
    world.clock.skip(400_000);
    data(new Blob(["late"]));
    await world.advance(0);
    me.media.voice.stop();
    await world.advance(10);
    expect((me.media.voice.getState() as { durationMs: number }).durationMs).toBeLessThanOrEqual(300_000);
  });
});

it("G each listener ends with the newest state, also when another listener changes it", () => {
  const state = new Observable("old");
  const seen: string[] = [];
  state.subscribe((value) => value === "preview" && state.set("idle"));
  state.subscribe((value) => seen.push(value));
  state.set("preview");
  expect(seen.at(-1)).toBe(state.getState());
});

it("H a slow line: a transfer that takes longer than the grant is not sent three times", async () => {
  await me.start();
  let puts = 0;
  const { files } = world.api;
  const put = files.put.bind(files);
  files.put = (...request) => {
    puts++;
    const status = put(...request);
    // It arrived in time for the storage, which checks the signature at the start, and too late for the API
    files.uploads.at(-1)!.state = "expired";
    return status;
  };
  me.media.uploads.add([{ file: pdf("a.pdf") }]);
  await world.advance(120_000);
  expect(puts).toBeLessThanOrEqual(3);
  expect(me.uploads).toMatchObject([{ state: "failed", failure: "UPLOAD_EXPIRED" }]);
});

it("I an answer that uploads are off is believed while the chat is minimised", async () => {
  await me.start();
  me.tab.chat.minimise();
  world.api.business.takesUploads = false;
  me.media.uploads.add([{ file: pdf("a.pdf") }]);
  await world.advance(10_000);
  expect(me.media.uploads.getState().isAllowed).toBe(false);
});
