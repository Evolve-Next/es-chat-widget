// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import messages from "../../../../contract/webchat/v1/fixtures/visitor/messages.json";
import { readMessage } from "../../../../src/webchat/contract/visitor";
import type { FileView } from "../../../../src/webchat/media";
import type { FakeLead } from "../../../webchat/fake-api";
import { MediaTab } from "../../../webchat/media-world";
import { World } from "../../../webchat/world";

let world: World;
let me: MediaTab;
let lead: FakeLead;
beforeEach(async () => {
  world = new World();
  me = new MediaTab(world);
  lead = await me.start();
});
afterEach(() => expect(world.api.violations).toEqual([]));

const give = (type = "image/jpeg", content = "picture") => world.api.files.give(lead, type, content);
const loads = () => world.api.count("GET /files/:id");
/** A viewer on the screen, with everything that it was told. */
const view = (id: string, available = true) => {
  const seen: FileView[] = [];
  const close = me.media.files.view({ id, available }, (file) => seen.push(file));
  return { seen, close, last: () => seen.at(-1) };
};

describe("a file", () => {
  it("is fetched with the headers and shown from a blob: address", async () => {
    const id = give();
    const { seen } = view(id);
    expect(seen).toEqual([{ state: "loading" }]);
    await world.advance(1000);
    expect(seen).toHaveLength(2);
    const file = seen[1] as Extract<FileView, { state: "ready" }>;
    expect(file).toEqual({ state: "ready", url: expect.stringMatching(/^blob:/), inline: "image", size: 7 });
    expect(await me.urls.get(file.url)!.text()).toBe("picture");
    const request = world.api.requests.find(({ path }) => path.includes("/files/"))!;
    expect(request.path).toBe(`/api/v1/webchat/files/${id}`);
    expect(request.headers).toEqual({ "x-widget-key": "wc_7kP9mX2q", authorization: `Bearer ${lead.secret}` });
  });

  it("is loaded once for several viewers, and released with the last one", async () => {
    const id = give();
    const first = view(id);
    const second = view(id);
    await world.advance(1000);
    expect(loads()).toBe(1);
    expect(second.last()).toEqual(first.last());
    // One that comes later has it at once
    const third = view(id);
    expect(third.seen).toEqual([first.last()]);
    first.close();
    first.close();
    second.close();
    expect(me.urls.size).toBe(1);
    third.close();
    expect(me.urls.size).toBe(0);
    view(id);
    await world.advance(1000);
    expect(loads()).toBe(2);
  });

  it("nobody looks at any more is not loaded to the end", async () => {
    const { seen, close } = view(give());
    await world.advance(5);
    close();
    await world.advance(1000);
    expect(seen).toEqual([{ state: "loading" }]);
    expect(me.urls.size).toBe(0);
    expect(me.aborted).toEqual(["GET /files/:id"]);
  });

  it("one viewer that fails does not stop the others", async () => {
    const id = give();
    const errors: unknown[] = [];
    const { error } = console;
    console.error = (...what: unknown[]) => errors.push(what);
    me.media.files.view({ id, available: true }, ({ state }) => {
      if (state === "ready") throw new Error("broken screen");
    });
    const { last } = view(id);
    await world.advance(1000);
    console.error = error;
    expect(last()).toMatchObject({ state: "ready" });
    expect(errors).toHaveLength(1);
  });
});

describe("what a browser may show", () => {
  it.each([
    ["image/png", "image"],
    ["image/webp", "image"],
    ["image/gif", "image"],
    ["video/mp4", "video"],
    ["video/webm", "video"],
    ["audio/mpeg", "audio"],
    ["audio/webm; codecs=opus", "audio"],
  ])("%s: as %s", async (type, inline) => {
    const { last } = view(give(type));
    await world.advance(1000);
    expect(last()).toMatchObject({ state: "ready", inline });
  });

  it.each([
    "text/html",
    "TEXT/HTML; charset=utf-8",
    "image/svg+xml",
    "application/xhtml+xml",
    "text/xml",
    "application/pdf",
    "text/plain",
    "application/javascript",
    "",
  ])("%j: only to save, and never under its own type", async (type) => {
    const { last } = view(give(type, "<script>alert(1)</script>"));
    await world.advance(1000);
    const file = last() as Extract<FileView, { state: "ready" }>;
    // A blob: address belongs to the customer's website: a page behind it could read everything there
    expect(file).toMatchObject({ state: "ready", inline: null });
    expect(me.urls.get(file.url)!.type).toBe("application/octet-stream");
  });
});

describe("a file that is gone", () => {
  it("is not asked for when the message says so", () => {
    const message = readMessage(messages.image_no_longer_available)!;
    const { media } = message.content as { media: { id: string; available: boolean } };
    expect(view(media.id, media.available).seen).toEqual([{ state: "unavailable" }]);
    expect(loads()).toBe(0);
  });

  it("missing, removed or of somebody else: all the same", async () => {
    const id = give();
    world.api.files.remove(id);
    const removed = view(id);
    const unknown = view("media_0dd1");
    await world.advance(1000);
    expect(removed.last()).toEqual({ state: "unavailable" });
    expect(unknown.last()).toEqual({ state: "unavailable" });
    me.media.files.retry(id);
    await world.advance(1000);
    expect(loads()).toBe(2);
  });

  it("can still be seen by who has it open", async () => {
    const id = give();
    const { last } = view(id);
    await world.advance(1000);
    world.api.files.remove(id);
    await world.advance(60_000);
    expect(last()).toMatchObject({ state: "ready" });
  });
});

describe("trouble on the way", () => {
  it("repeats what nobody answered", async () => {
    world.lose("response", "GET /files/:id", 3);
    const { seen } = view(give());
    await world.advance(10_000);
    expect(seen.map(({ state }) => state)).toEqual(["loading", "ready"]);
  });

  it("then says so, and tries again when asked to", async () => {
    world.lose("request", "GET /files/:id", 6);
    const id = give();
    const { seen } = view(id);
    await world.advance(60_000);
    expect(seen.map(({ state }) => state)).toEqual(["loading", "failed"]);
    me.media.files.retry(id);
    await world.advance(1000);
    expect(seen.map(({ state }) => state)).toEqual(["loading", "failed", "loading", "ready"]);
    me.media.files.retry(id);
    await world.advance(1000);
    expect(loads()).toBe(1);
  });

  it("files are not handed out for now: failed, not gone", async () => {
    world.api.files.isSuspended = true;
    const id = give();
    const { last } = view(id);
    await world.advance(1000);
    expect(last()).toEqual({ state: "failed" });
    expect(loads()).toBe(1);
    world.api.files.isSuspended = false;
    me.media.files.retry(id);
    await world.advance(1000);
    expect(last()).toMatchObject({ state: "ready" });
  });

  it("waits offline", async () => {
    me.tab.goOffline();
    const { last } = view(give());
    await world.advance(300_000);
    expect(last()).toEqual({ state: "loading" });
    me.tab.goOnline();
    await world.advance(1000);
    expect(last()).toMatchObject({ state: "ready" });
  });
});

describe("the end of the conversation", () => {
  it("a reset lets go of every file at once, and an answer that comes later changes nothing", async () => {
    const shown = view(give());
    await world.advance(1000);
    const loading = view(give());
    await world.advance(5);
    me.tab.chat.reset();
    expect(me.urls.size).toBe(0);
    await world.advance(5000);
    expect(me.urls.size).toBe(0);
    expect(loading.seen).toEqual([{ state: "loading" }]);
    // The screen takes its viewers away a moment later
    shown.close();
    loading.close();
  });

  it("without a conversation there are no files", async () => {
    const id = give();
    me.tab.chat.reset();
    expect(view(id).seen).toEqual([{ state: "unavailable" }]);
    await world.advance(1000);
    expect(loads()).toBe(0);
  });

  it("a file is how this tab learns that the conversation is over", async () => {
    const id = give();
    world.socketsWork = false;
    lead.over = "CONVERSATION_REVOKED";
    view(id);
    await world.advance(2000);
    expect(me.tab.state.phase).toBe("welcome");
    expect(me.urls.size).toBe(0);
  });

  it("nothing is left when the chat is taken away", async () => {
    view(give());
    await world.advance(1000);
    me.media.destroy();
    expect(me.urls.size).toBe(0);
  });

  it("switched-off uploads leave received files alone", async () => {
    world.api.business.takesUploads = false;
    me.tab.chat.checkAvailability();
    const { last } = view(give());
    await world.advance(1000);
    expect(last()).toMatchObject({ state: "ready" });
  });
});
