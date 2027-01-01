// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import states from "../../../../contract/webchat/v1/fixtures/visitor/upload.states.json";
import type { Upload } from "../../../../src/webchat/media";
import { MEDIA_TEXT, uploadProblem } from "../../../../src/webchat/media/text";
import { examples } from "../../../webchat/fake-api";
import { makeFile, MediaTab, pdf } from "../../../webchat/media-world";
import { World } from "../../../webchat/world";

let world: World;
let me: MediaTab;
beforeEach(() => {
  world = new World();
  me = new MediaTab(world);
});
afterEach(() => expect(world.api.violations).toEqual([]));

const { add, cancel, retry } = {
  add: (...names: string[]) => me.media.uploads.add(names.map((name) => ({ file: pdf(name) }))),
  cancel: (name: string) => me.media.uploads.cancel(me.uploads.find((upload) => upload.name === name)!.key),
  retry: (name: string) => me.media.uploads.retry(me.uploads.find((upload) => upload.name === name)!.key),
};
const files = () => world.api.files;
const count = (route: string) => world.api.count(route);
const received = () =>
  world.api.lead.messages.flatMap((message) => (message.document as { filename: string } | undefined)?.filename ?? []);
const shown = () => me.uploads.map(({ name, state, failure }) => `${name} ${failure ?? state}`);
const settled = () => {
  expect(files().reserved).toEqual([]);
  expect(me.puts).toBe(0);
};

describe("before the first accepted text", () => {
  it("no file can go, and nothing is asked", async () => {
    me.tab.chat.open();
    await world.advance(1000);
    expect(me.media.uploads.getState().isAllowed).toBe(false);
    expect(add("a.pdf")).toEqual({ keys: [], refused: [{ name: "a.pdf", reason: "UPLOADS_DISABLED" }] });
    me.tab.chat.send("Hello");
    // On its way is not accepted
    expect(add("a.pdf").keys).toEqual([]);
    await world.advance(1000);
    expect(me.media.uploads.getState().isAllowed).toBe(true);
    expect(count("POST /uploads")).toBe(0);
  });

  it("nor when the business switched uploads off in its settings", async () => {
    me = new MediaTab(world, { features: { uploads: false } });
    await me.start();
    expect(me.media.uploads.getState().isAllowed).toBe(false);
    expect(add("a.pdf").keys).toEqual([]);
  });
});

describe("one file", () => {
  it("goes from the grant to a message, with its caption", async () => {
    const lead = await me.start();
    const { keys } = me.media.uploads.add([
      { file: makeFile("front.jpg", 4000, "image/jpeg"), caption: " Front view " },
    ]);
    expect(me.uploads).toMatchObject([
      { key: keys[0], name: "front.jpg", kind: "image", size: 4000, caption: "Front view", state: "waiting" },
    ]);
    const seen = new Set<string>();
    me.media.uploads.subscribe(({ items }) => items.forEach((item) => seen.add(`${item.state} ${item.progress}`)));
    await world.advance(10_000);
    expect([...seen]).toEqual([
      "uploading 0",
      "uploading 0.25",
      "uploading 0.5",
      "uploading 0.75",
      "uploading 1",
      "checking 1",
    ]);
    expect(me.uploads).toEqual([]);
    expect(lead.messages.at(-1)).toMatchObject({
      type: "image",
      image: { id: files().uploads[0]!.mediaId, caption: "Front view" },
    });
    expect(count("POST /messages")).toBe(1);
    settled();
  });

  it.each([
    ["clip.mp4", "video/mp4", "video", {}],
    ["song.mp3", "audio/mpeg", "audio", { voice: false }],
    ["brief.pdf", "application/pdf", "document", { filename: "brief.pdf" }],
  ])("%s is sent as the contract wants it", async (name, type, kind, content) => {
    await me.start();
    me.media.uploads.add([{ file: makeFile(name, 10, type) }]);
    await world.advance(10_000);
    const sent = world.api.requests.filter(
      ({ method, path }) => `${method} ${path}` === "POST /api/v1/webchat/messages",
    );
    expect(sent).toHaveLength(1);
    const body = sent[0]!.body as Record<string, object>;
    expect(body).toMatchObject({ type: kind, [kind]: { id: files().uploads[0]!.mediaId, ...content } });
    expect(Object.keys(body[kind]!)).toEqual(["id", ...Object.keys(content)]);
  });

  it("asks less and less often while the check takes long, and waits for a scanner that is away", async () => {
    await me.start();
    files().scannerWorks = false;
    add("a.pdf");
    await world.advance(600_000);
    expect(shown()).toEqual(["a.pdf checking"]);
    expect(received()).toEqual([]);
    expect(count("GET /uploads/:id")).toBeLessThan(30);
    files().scannerWorks = true;
    await world.advance(31_000);
    expect(received()).toEqual(["a.pdf"]);
  });

  it.each(Object.entries(states).filter(([name]) => name.startsWith("rejected_")))(
    "%s: says why, sends nothing, and cannot be repeated",
    async (_, { payload }) => {
      const reason = (payload as { reason: string }).reason;
      await me.start();
      files().verdicts.set("a.pdf", reason);
      add("a.pdf");
      await world.advance(10_000);
      expect(me.uploads).toMatchObject([{ state: "failed", failure: reason, canRetry: false }]);
      expect(uploadProblem(reason)).not.toBe(uploadProblem("anything else"));
      expect(count("POST /messages")).toBe(0);
      settled();
      cancel("a.pdf");
      expect(me.uploads).toEqual([]);
    },
  );

  it("a check that failed can be repeated, with a new reservation", async () => {
    await me.start();
    files().verdicts.set("a.pdf", "PROCESSING_FAILED");
    add("a.pdf");
    await world.advance(10_000);
    expect(me.uploads).toMatchObject([{ failure: "PROCESSING_FAILED", canRetry: true }]);
    files().verdicts.clear();
    retry("a.pdf");
    await world.advance(10_000);
    expect(received()).toEqual(["a.pdf"]);
    expect(files().uploads).toHaveLength(2);
    settled();
  });

  it("an upload that the API cancelled is not sent again behind the Visitor's back", async () => {
    await me.start();
    files().scannerWorks = false;
    add("a.pdf");
    await world.advance(3000);
    files().uploads[0]!.state = "cancelled";
    await world.advance(30_000);
    expect(me.uploads).toMatchObject([{ failure: "UPLOAD_EXPIRED", canRetry: true }]);
    files().scannerWorks = true;
    retry("a.pdf");
    await world.advance(10_000);
    expect(received()).toEqual(["a.pdf"]);
  });
});

describe("several files", () => {
  it("at most two transfers at once, one message each", async () => {
    await me.start();
    add("1.pdf", "2.pdf", "3.pdf", "4.pdf", "5.pdf");
    await world.advance(20_000);
    expect(received().sort()).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf", "5.pdf"]);
    expect(me.mostPuts).toBe(2);
    expect(files().overbooked).toBe(0);
    settled();
  });

  it("a sixth is refused with a reason, and the five go", async () => {
    await me.start();
    const result = add("1.pdf", "2.pdf", "3.pdf", "4.pdf", "5.pdf", "6.pdf");
    expect(result.keys).toHaveLength(5);
    expect(result.refused).toEqual([{ name: "6.pdf", reason: "TOO_MANY_FILES" }]);
    await world.advance(20_000);
    expect(received()).toHaveLength(5);
  });

  it("one that fails does not hold up the other four", async () => {
    await me.start();
    files().verdicts.set("2.pdf", "FILE_UNSAFE");
    add("1.pdf", "2.pdf", "3.pdf", "4.pdf", "5.pdf");
    await world.advance(20_000);
    expect(received().sort()).toEqual(["1.pdf", "3.pdf", "4.pdf", "5.pdf"]);
    expect(shown()).toEqual(["2.pdf FILE_UNSAFE"]);
    settled();
  });

  it("files whose check is done at the first answer leave their places too", async () => {
    await me.start();
    files().scanMs = 0;
    world.lose("response", "POST /uploads/:id/complete", 2);
    add("1.pdf", "2.pdf", "3.pdf", "4.pdf");
    await world.advance(30_000);
    expect(received().sort()).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf"]);
  });

  it("one that is checked for long leaves its place to the next", async () => {
    await me.start();
    files().scannerWorks = false;
    add("1.pdf", "2.pdf", "3.pdf");
    await world.advance(5000);
    expect(shown()).toEqual(["1.pdf checking", "2.pdf checking", "3.pdf checking"]);
  });
});

describe("cancelling", () => {
  it.each([
    ["before the grant is asked for", 0, 0],
    ["while the grant is on its way", 5, 1],
    ["before the answer is here", 15, 1],
    ["during the transfer", 45, 1],
    ["during the check", 500, 1],
  ])("%s: stops, frees the space and sends nothing", async (_, after, reservations) => {
    await me.start();
    add("a.pdf");
    if (!after) add("b.pdf", "c.pdf");
    await world.advance(after);
    cancel(after ? "a.pdf" : "c.pdf");
    await world.advance(20_000);
    expect(me.uploads).toEqual([]);
    expect(received()).toEqual(after ? [] : ["a.pdf", "b.pdf"]);
    expect(files().uploads.filter(({ name }) => name === (after ? "a.pdf" : "c.pdf"))).toHaveLength(reservations);
    expect(count("DELETE /uploads/:id")).toBe(reservations);
    settled();
  });

  it("frees the space also when nobody answered the request for the grant", async () => {
    await me.start();
    world.lose("response", "POST /uploads", 2);
    add("a.pdf");
    await world.advance(25);
    cancel("a.pdf");
    await world.advance(20_000);
    expect(files().uploads).toMatchObject([{ state: "cancelled" }]);
    settled();
  });

  it("repeats a cancellation that nobody answered", async () => {
    await me.start();
    add("a.pdf");
    await world.advance(45);
    world.lose("request", "DELETE /uploads/:id", 2);
    cancel("a.pdf");
    await world.advance(10_000);
    expect(count("DELETE /uploads/:id")).toBe(1);
    settled();
  });

  it("frees the space when the last answer was no answer about the reservation", async () => {
    await me.start();
    world.lose("response", "POST /uploads");
    add("a.pdf");
    await world.advance(100);
    world.api.refuseNext("POST /uploads", "SERVICE_UNAVAILABLE");
    await world.advance(1000);
    cancel("a.pdf");
    await world.advance(10_000);
    expect(files().uploads).toMatchObject([{ state: "cancelled" }]);
    settled();
  });

  it.each(["UPLOAD_UNAVAILABLE", "UPLOADS_DISABLED"])(
    "frees the space of a lost answer although the repeated request was refused with %s",
    async (code) => {
      await me.start();
      world.lose("response", "POST /uploads");
      add("a.pdf");
      await world.advance(100);
      world.api.refuseNext("POST /uploads", code);
      await world.advance(10_000);
      expect(shown()).toEqual([`a.pdf ${code}`]);
      expect(files().uploads).toMatchObject([{ state: "cancelled" }]);
      settled();
    },
  );

  it.each(["UPLOAD_UNAVAILABLE", "UPLOADS_DISABLED"])(
    "frees the space of a lost answer although giving it back was refused with %s at first",
    async (code) => {
      await me.start();
      world.lose("response", "POST /uploads");
      add("a.pdf");
      await world.advance(100);
      cancel("a.pdf");
      world.api.refuseNext("POST /uploads", code, 3);
      await world.advance(60_000);
      expect(files().uploads).toMatchObject([{ state: "cancelled" }]);
      settled();
    },
  );

  it("asks no longer than a grant lives whether an answer got lost", async () => {
    await me.start();
    world.lose("response", "POST /uploads");
    add("a.pdf");
    await world.advance(100);
    cancel("a.pdf");
    world.api.refuseNext("POST /uploads", "UPLOAD_UNAVAILABLE", 1000);
    await world.advance(11 * 60_000);
    const asked = count("POST /uploads");
    expect(asked).toBeLessThan(35);
    await world.advance(30 * 60_000);
    expect(count("POST /uploads")).toBe(asked);
  });

  it("during a long outage: comes through afterwards, and holds up nobody", async () => {
    await me.start();
    add("1.pdf", "2.pdf");
    await world.advance(45);
    world.isUp = false;
    cancel("1.pdf");
    cancel("2.pdf");
    await world.advance(300_000);
    world.isUp = true;
    add("3.pdf");
    await world.advance(40_000);
    expect(received()).toEqual(["3.pdf"]);
    settled();
  });

  it("the next file waits for the place of a cancelled one", async () => {
    await me.start();
    me.stalls = true;
    add("1.pdf", "2.pdf", "3.pdf");
    await world.advance(45);
    world.lose("request", "DELETE /uploads/:id", 1);
    cancel("1.pdf");
    // The first request to cancel is lost, and the second one follows a second later
    await world.advance(900);
    expect(count("POST /uploads")).toBe(2);
    await world.advance(500);
    expect(count("DELETE /uploads/:id")).toBe(1);
    expect(count("POST /uploads")).toBe(3);
    expect(files().overbooked).toBe(0);
  });

  it("the next file starts only when the API knows that the place is free", async () => {
    await me.start();
    add("1.pdf", "2.pdf", "3.pdf");
    await world.advance(45);
    cancel("1.pdf");
    await world.advance(20_000);
    expect(received().sort()).toEqual(["2.pdf", "3.pdf"]);
    expect(files().overbooked).toBe(0);
  });
});

describe("lost answers", () => {
  it.each([
    ["POST /uploads", "request"],
    ["POST /uploads", "response"],
    ["POST /uploads/:id/complete", "request"],
    ["POST /uploads/:id/complete", "response"],
    ["GET /uploads/:id", "response"],
    ["PUT storage", "request", 2],
    ["PUT storage", "response", 2],
    ["DELETE /uploads/:id", "response"],
  ] as [string, "request" | "response", number?][])(
    "%s (%s): one reservation and one message",
    async (route, what, times = 3) => {
      await me.start();
      world.lose(what, route, times);
      add("a.pdf");
      await world.advance(60_000);
      expect(received()).toEqual(["a.pdf"]);
      expect(files().uploads).toHaveLength(1);
      expect(count("POST /messages")).toBe(1);
      settled();
    },
  );

  it("a transfer without an answer: asks the API each time, and repeats it twice at most", async () => {
    await me.start();
    world.lose("request", "PUT storage", 3);
    add("a.pdf");
    await world.advance(2500);
    expect(shown()).toEqual(["a.pdf uploading"]);
    await world.advance(30_000);
    expect(me.uploads).toMatchObject([{ failure: "NETWORK", canRetry: true }]);
    expect(count("GET /uploads/:id")).toBe(3);
    expect(files().uploads).toHaveLength(1);
    settled();
  });

  it("a transfer without an answer that the API has taken over is not repeated", async () => {
    await me.start();
    let puts = 0;
    const put = files().put.bind(files());
    files().put = (...request) => {
      puts++;
      const status = put(...request);
      Object.assign(files().uploads[0]!, { state: "processing", completedAt: world.clock.time });
      return status;
    };
    world.lose("response", "PUT storage");
    add("a.pdf");
    await world.advance(20_000);
    expect(received()).toEqual(["a.pdf"]);
    expect(puts).toBe(1);
  });

  it("a storage that takes each file once: its refusal of the second copy is fine", async () => {
    await me.start();
    files().isWriteOnce = true;
    world.lose("response", "PUT storage");
    add("a.pdf");
    await world.advance(20_000);
    expect(received()).toEqual(["a.pdf"]);
    expect(files().uploads).toHaveLength(1);
  });

  it("gives up after five repeats, gives the space back, and starts anew when asked to", async () => {
    await me.start();
    world.lose("response", "POST /uploads", 6);
    add("a.pdf");
    await world.advance(31_500);
    expect(me.uploads).toMatchObject([{ state: "failed", failure: "NETWORK", canRetry: true }]);
    await world.advance(10_000);
    expect(files().uploads).toMatchObject([{ state: "cancelled" }]);
    retry("a.pdf");
    await world.advance(10_000);
    expect(received()).toEqual(["a.pdf"]);
    expect(files().uploads).toHaveLength(2);
    settled();
  });

  it("two files that failed do not keep the places from the others", async () => {
    await me.start();
    world.lose("request", "PUT storage", 6);
    add("1.pdf", "2.pdf", "3.pdf", "4.pdf");
    await world.advance(60_000);
    expect(shown()).toEqual(["1.pdf NETWORK", "2.pdf NETWORK"]);
    expect(received().sort()).toEqual(["3.pdf", "4.pdf"]);
    expect(files().overbooked).toBe(0);
  });

  it("a retry during the check does not send the file again", async () => {
    await me.start();
    files().scannerWorks = false;
    add("a.pdf");
    await world.advance(5000);
    world.lose("request", "GET /uploads/:id", 6);
    await world.advance(60_000);
    expect(shown()).toEqual(["a.pdf NETWORK"]);
    files().scannerWorks = true;
    let puts = 0;
    const put = files().put.bind(files());
    files().put = (...request) => (puts++, put(...request));
    retry("a.pdf");
    await world.advance(20_000);
    expect(received()).toEqual(["a.pdf"]);
    expect(puts).toBe(0);
    expect(files().uploads).toHaveLength(1);
  });

  it("gives up a failed file with its reservation", async () => {
    await me.start();
    world.lose("response", "POST /uploads", 6);
    add("a.pdf");
    await world.advance(60_000);
    cancel("a.pdf");
    await world.advance(10_000);
    settled();
  });

  it("waits offline without using up its attempts", async () => {
    await me.start();
    add("a.pdf");
    await world.advance(45);
    me.tab.goOffline();
    await world.advance(300_000);
    expect(shown()).toEqual(["a.pdf uploading"]);
    me.tab.goOnline();
    await world.advance(10_000);
    expect(received()).toEqual(["a.pdf"]);
    expect(files().uploads).toHaveLength(1);
  });

  it("starts a transfer again that stands still", async () => {
    await me.start();
    me.stalls = true;
    add("a.pdf");
    await world.advance(30_000);
    me.stalls = false;
    expect(received()).toEqual([]);
    await world.advance(60_000);
    expect(received()).toEqual(["a.pdf"]);
  });
});

it("starts a transfer again that stops halfway", async () => {
  await me.start();
  me.stallsAfter = 2;
  add("a.pdf");
  await world.advance(1000);
  expect(me.uploads).toMatchObject([{ state: "uploading", progress: 0.5 }]);
  me.stallsAfter = null;
  await world.advance(50_000);
  expect(received()).toEqual([]);
  await world.advance(20_000);
  expect(received()).toEqual(["a.pdf"]);
  expect(files().uploads).toHaveLength(1);
});

it("gives up on a line that carries nothing for as long as the grant lives", async () => {
  await me.start();
  me.stalls = true;
  add("a.pdf");
  await world.advance(500_000);
  expect(shown()).toEqual(["a.pdf uploading"]);
  await world.advance(200_000);
  expect(shown()).toEqual(["a.pdf NETWORK"]);
  expect(files().uploads).toHaveLength(1);
  settled();
});

describe("a grant that has expired", () => {
  it("is given back and replaced", async () => {
    await me.start();
    add("a.pdf");
    await world.advance(45);
    me.tab.goOffline();
    await world.advance(601_000);
    me.tab.goOnline();
    await world.advance(20_000);
    expect(received()).toEqual(["a.pdf"]);
    expect(files().uploads.map(({ state }) => state)).toEqual(["expired", "ready"]);
    settled();
  });

  it("also when only the storage noticed", async () => {
    await me.start();
    add("a.pdf");
    await world.advance(21);
    files().uploads[0]!.grantedAt -= 700_000;
    await world.advance(20_000);
    expect(received()).toEqual(["a.pdf"]);
    expect(files().uploads).toHaveLength(2);
    settled();
  });

  it("or the API, after the transfer", async () => {
    await me.start();
    add("a.pdf");
    await world.advance(65);
    files().uploads[0]!.state = "expired";
    await world.advance(20_000);
    expect(received()).toEqual(["a.pdf"]);
    settled();
  });

  it("a storage that refuses every grant ends in a failure, not in a loop", async () => {
    await me.start();
    files().put = () => 403;
    add("a.pdf");
    await world.advance(120_000);
    expect(me.uploads).toMatchObject([{ failure: "STORAGE_REFUSED", canRetry: true }]);
    expect(files().uploads.length).toBeLessThanOrEqual(3);
    settled();
  });
});

describe("limits", () => {
  it("pauses all files for as long as the API says, then goes on by itself", async () => {
    await me.start();
    files().attemptsPerMinute = 2;
    add("1.pdf", "2.pdf", "3.pdf", "4.pdf");
    await world.advance(10_000);
    const { pausedUntil } = me.media.uploads.getState();
    expect(pausedUntil! - world.clock.time).toBeGreaterThan(40_000);
    expect(received()).toHaveLength(2);
    expect(shown()).toEqual(["3.pdf waiting", "4.pdf waiting"]);
    const asked = count("POST /uploads");
    await world.advance(40_000);
    expect(count("POST /uploads")).toBe(asked);
    await world.advance(30_000);
    expect(received()).toHaveLength(4);
    expect(me.media.uploads.getState().pausedUntil).toBeNull();
  });

  it("waits for a place that another tab keeps, but not for ever", async () => {
    await me.start();
    const { handle } = files();
    files().handle = (route, ...rest) => {
      if (route !== "POST /uploads") return handle.call(files(), route, ...rest);
      const body = { ...examples("errors").UPLOAD_RATE_LIMITED! };
      return { status: 429, body };
    };
    add("1.pdf");
    await world.advance(590_000);
    expect(shown()).toEqual(["1.pdf waiting"]);
    await world.advance(60_000);
    expect(shown()).toEqual(["1.pdf UPLOAD_RATE_LIMITED"]);
  });

  it("a limit for hours, such as the one per day: says so at once, and when to come back", async () => {
    await me.start();
    files().attemptsPerMinute = 0;
    const { handle } = files();
    files().handle = (route, ...rest) => {
      const answer = handle.call(files(), route, ...rest);
      if (route !== "POST /uploads" || typeof answer !== "object" || !answer || !("body" in answer)) return answer;
      return { ...answer, body: { ...answer.body, payload: { code: "UPLOAD_RATE_LIMITED", retry_after: 7200 } } };
    };
    // As the first attempt of the minute would be counted
    files().attemptsPerMinute = -1;
    add("1.pdf");
    await world.advance(1000);
    expect(me.uploads).toMatchObject([{ state: "failed", failure: "UPLOAD_RATE_LIMITED", canRetry: true }]);
    expect(me.uploads[0]!.retryAt! - world.clock.time).toBeGreaterThan(7_190_000);
    expect(me.media.uploads.getState().pausedUntil).toBeNull();
  });

  it("full storage: the decided text, and a smaller file still goes", async () => {
    await me.start();
    files().capacity = 1500;
    me.media.uploads.add([{ file: pdf("big.pdf", 2000) }, { file: pdf("small.pdf", 1000) }]);
    await world.advance(10_000);
    expect(shown()).toEqual(["big.pdf UPLOAD_UNAVAILABLE"]);
    expect(uploadProblem("UPLOAD_UNAVAILABLE")).toBe(
      "File sharing is temporarily unavailable. You can still send text messages.",
    );
    expect(received()).toEqual(["small.pdf"]);
    me.tab.chat.send("Still here");
    await world.advance(1000);
    expect(me.tab.texts).toContain("Still here");
  });

  it.each([
    ["FILE_TOO_LARGE", false],
    ["UNSUPPORTED_FILE_TYPE", false],
    ["VALIDATION_FAILED", false],
    ["INVALID_REQUEST", false],
    ["MESSAGE_ID_CONFLICT", true],
    ["UPLOAD_UNAVAILABLE", true],
  ])("the API refuses the grant with %s", async (code, canRetry) => {
    await me.start();
    world.api.refuseNext("POST /uploads", code);
    add("a.pdf", "b.pdf");
    await world.advance(10_000);
    expect(me.uploads).toMatchObject([{ name: "a.pdf", failure: code, canRetry }]);
    expect(received()).toEqual(["b.pdf"]);
    if (!canRetry) return;
    retry("a.pdf");
    await world.advance(10_000);
    expect(received()).toEqual(["b.pdf", "a.pdf"]);
  });
});

describe("a file that the API no longer keeps, as no message took it within a day", () => {
  const DAY = 24 * 60 * 60_000;
  const ids = () => new Set(files().uploads.map(({ clientId }) => clientId));
  const failed = () => me.tab.state.items.filter(({ failure }) => failure);

  it("the message was on its way when the connection went: the file goes again, once, with a new ID", async () => {
    await me.start();
    world.lose("request", "POST /messages");
    add("1.pdf");
    while (me.uploads.length) await world.advance(1);
    me.tab.goOffline();
    expect(count("POST /messages")).toBe(0);
    await world.advance(DAY + 60_000);
    me.tab.goOnline();
    await world.advance(30_000);
    expect(received()).toEqual(["1.pdf"]);
    expect(count("POST /messages")).toBe(2);
    expect(ids().size).toBe(2);
    expect(failed()).toEqual([]);
    expect(me.uploads).toEqual([]);
    expect(me.media.uploads.getState().unsent).toBe(0);
    settled();
  });

  it("the check was not over when the connection went: the same", async () => {
    await me.start();
    add("1.pdf");
    while (shown()[0] !== "1.pdf checking") await world.advance(1);
    me.tab.goOffline();
    await world.advance(DAY + 60_000);
    me.tab.goOnline();
    await world.advance(60_000);
    // Whether the page had given up meanwhile or not
    if (me.uploads.length) retry("1.pdf");
    await world.advance(60_000);
    expect(received()).toEqual(["1.pdf"]);
    expect(ids().size).toBe(2);
    expect(me.uploads).toEqual([]);
    settled();
  });

  it("gone every time: no loop, and 'Try again' sends it with a new ID", async () => {
    await me.start();
    world.api.refuseNext("POST /messages", "FILE_NOT_FOUND", 100);
    add("1.pdf");
    await world.advance(600_000);
    expect(count("POST /messages")).toBe(3);
    expect(ids().size).toBe(3);
    expect(failed()).toEqual([]);
    expect(me.uploads).toMatchObject([{ name: "1.pdf", failure: "UPLOAD_EXPIRED", canRetry: true }]);
    expect(uploadProblem("UPLOAD_EXPIRED")).toBe("The file was not sent. Please try again.");
    settled();
    world.api.refuseNothing();
    retry("1.pdf");
    await world.advance(30_000);
    expect(received()).toEqual(["1.pdf"]);
    expect(ids().size).toBe(4);
    expect(me.uploads).toEqual([]);
  });

  it("the chat ends before it went again: it counts as not sent", async () => {
    await me.start();
    world.api.refuseNext("POST /messages", "FILE_NOT_FOUND");
    add("1.pdf");
    while (ids().size < 2) await world.advance(1);
    me.tab.chat.reset();
    expect(me.media.uploads.getState().unsent).toBe(1);
  });
});

describe("the chat takes nothing now, and nobody says why", () => {
  it.each(["POST /uploads", "POST /uploads/:id/complete"])(
    "%s: every file stops, the chat knows, and nothing is tried again by itself",
    async (route) => {
      await me.start();
      world.api.refuseNext(route, "CHAT_UNAVAILABLE", 100);
      add("1.pdf", "2.pdf", "3.pdf");
      await world.advance(5000);
      expect(shown()).toEqual(["1", "2", "3"].map((name) => `${name}.pdf CHAT_UNAVAILABLE`));
      expect(me.tab.state.isAvailable).toBe(false);
      settled();
      const asked = count(route);
      expect(asked).toBeLessThanOrEqual(2);
      await world.advance(600_000);
      expect(count(route)).toBe(asked);

      world.api.refuseNothing();
      retry("2.pdf");
      await world.advance(10_000);
      expect(received()).toEqual(["2.pdf"]);
      expect(shown()).toHaveLength(2);
    },
  );

  it("a file that is already being checked goes on", async () => {
    await me.start();
    files().scannerWorks = false;
    add("1.pdf");
    await world.advance(2000);
    expect(shown()).toEqual(["1.pdf checking"]);
    world.api.refuseNext("POST /uploads", "CHAT_UNAVAILABLE");
    add("2.pdf");
    await world.advance(1000);
    expect(shown()).toEqual(["1.pdf checking", "2.pdf CHAT_UNAVAILABLE"]);
    files().scannerWorks = true;
    await world.advance(120_000);
    expect(received()).toEqual(["1.pdf"]);
    expect(shown()).toEqual(["2.pdf CHAT_UNAVAILABLE"]);
  });

  it("a refusal from the chat before a reset does not make the next one unavailable", async () => {
    const old = await me.start();
    world.api.refuseNext("POST /uploads", "CHAT_UNAVAILABLE");
    add("1.pdf");
    // It is on its way back
    while (count("POST /uploads") === 0) await world.advance(1);
    expect(me.tab.state.isAvailable).toBe(true);
    me.tab.chat.reset();
    me.tab.chat.send("A new chat");
    await world.advance(2000);
    expect(me.tab.state).toMatchObject({ phase: "active", isAvailable: true });
    // Nor does one that is reported only now
    const refusal = { code: "CHAT_UNAVAILABLE", verdict: "unavailable", retryAfterMs: 0 } as const;
    me.tab.chat.reportFailure({ ...refusal, message: "" } as never, old.secret);
    expect(me.tab.state.isAvailable).toBe(true);
    add("2.pdf");
    await world.advance(10_000);
    expect(world.api.leads[1]!.messages).toHaveLength(2);
  });

  it("the text hints at no reason", () => {
    expect(uploadProblem("CHAT_UNAVAILABLE")).toBe("The file was not sent.");
  });
});

it("a picture with too many pixels is not told that it is larger than 16 MB", async () => {
  await me.start();
  files().verdicts.set("wide.png", "FILE_TOO_LARGE");
  me.media.uploads.add([{ file: makeFile("wide.png", 1000, "image/png") }]);
  await world.advance(10_000);
  const [{ failure, kind, canRetry }] = me.uploads as [Upload];
  expect(canRetry).toBe(false);
  expect(uploadProblem(failure!, kind)).toBe("This picture is too large to check. Please send a smaller one.");
  // Before the upload, and for every other file, it is the size
  expect(uploadProblem("FILE_TOO_LARGE")).toBe("This file is larger than 16 MB.");
  expect(uploadProblem("FILE_TOO_LARGE", "video")).toBe("This file is larger than 16 MB.");
});

describe("the business switches uploads off", () => {
  it("during a transfer: everything stops and is given back, and text goes on", async () => {
    await me.start();
    add("1.pdf", "2.pdf", "3.pdf");
    await world.advance(45);
    world.api.business.takesUploads = false;
    await world.advance(20_000);
    expect(shown()).toEqual(["1.pdf UPLOADS_DISABLED", "2.pdf UPLOADS_DISABLED", "3.pdf UPLOADS_DISABLED"]);
    expect(me.media.uploads.getState().isAllowed).toBe(false);
    expect(add("4.pdf").refused).toEqual([{ name: "4.pdf", reason: "UPLOADS_DISABLED" }]);
    // Nothing is tried again while it is off
    retry("1.pdf");
    expect(shown()[0]).toBe("1.pdf UPLOADS_DISABLED");
    settled();

    world.api.business.takesUploads = true;
    me.tab.chat.checkAvailability();
    await world.advance(1000);
    retry("1.pdf");
    await world.advance(10_000);
    expect(received()).toEqual(["1.pdf"]);
  });

  it("while the chat is minimised: believed until the engine hears something newer", async () => {
    await me.start();
    me.tab.chat.minimise();
    world.api.business.takesUploads = false;
    add("1.pdf", "2.pdf");
    await world.advance(10_000);
    expect(shown()).toEqual(["1.pdf UPLOADS_DISABLED", "2.pdf UPLOADS_DISABLED"]);
    expect(me.media.uploads.getState().isAllowed).toBe(false);
    world.api.business.takesUploads = true;
    me.tab.chat.open();
    await world.advance(1000);
    expect(me.media.uploads.getState().isAllowed).toBe(true);
    retry("1.pdf");
    await world.advance(10_000);
    expect(received()).toEqual(["1.pdf"]);
  });

  it("while files are checked: the news alone stops them, also when they are ready", async () => {
    const lead = await me.start();
    files().scannerWorks = false;
    add("1.pdf");
    await world.advance(5000);
    world.api.business.takesUploads = false;
    const { payload } = { payload: { available: true, can_start: true, can_send: true, can_react: true } };
    world.api.signal(lead, {
      event: "availability.changed",
      data: { ...payload, can_upload: false, can_submit_csat: true, retry_after: null },
    });
    await world.advance(5000);
    expect(shown()).toEqual(["1.pdf UPLOADS_DISABLED"]);
    expect(count("POST /messages")).toBe(0);
    settled();
  });
});

describe("the business switches uploads off after the check of a file", () => {
  it("the refused message says it to the others too, once", async () => {
    await me.start();
    files().scannerWorks = false;
    add("1.pdf", "2.pdf");
    await world.advance(5000);
    world.api.business.takesUploads = false;
    // Only the first one is ready, and goes to POST /messages
    me.tab.chat.minimise();
    files().scannerWorks = true;
    await world.advance(20_000);
    expect(me.media.uploads.getState().isAllowed).toBe(false);
    expect(me.tab.state.items.filter(({ failure }) => failure === "UPLOADS_DISABLED").length).toBeGreaterThan(0);
    const asked = count("GET /availability");
    await world.advance(60_000);
    expect(count("GET /availability") - asked).toBeLessThanOrEqual(1);
  });
});

describe("the end of the conversation", () => {
  const phases = [
    ["the grant", 15],
    ["the transfer", 45],
    ["the check", 500],
  ] as const;

  it.each(phases)("a reset during %s stops everything, and nothing reaches the new conversation", async (_, after) => {
    const old = await me.start();
    add("1.pdf", "2.pdf", "3.pdf");
    await world.advance(after);
    me.tab.chat.reset();
    expect(me.uploads).toEqual([]);
    expect(me.media.uploads.getState()).toMatchObject({ isAllowed: false, pausedUntil: null });
    me.tab.chat.send("A new chat");
    await world.advance(60_000);
    const [, fresh] = world.api.leads;
    expect(fresh!.messages).toHaveLength(1);
    expect(old.messages).toHaveLength(1);
    expect(files().uploads.every(({ lead }) => lead === old)).toBe(true);
    settled();
    add("4.pdf");
    await world.advance(10_000);
    expect(fresh!.messages).toHaveLength(2);
  });

  it.each(phases)("a reset in another tab during %s does the same", async (_, after) => {
    await me.start();
    const other = world.tab();
    other.chat.open();
    await world.advance(1000);
    add("1.pdf", "2.pdf");
    await world.advance(after);
    other.chat.reset();
    other.chat.send("A new chat");
    await world.advance(60_000);
    expect(me.uploads).toEqual([]);
    expect(world.api.leads.map(({ messages }) => messages.length)).toEqual([1, 1]);
    settled();
  });

  it.each(["CONVERSATION_EXPIRED", "CONVERSATION_REVOKED"] as const)("%s is noticed by an upload", async (code) => {
    const lead = await me.start();
    world.socketsWork = false;
    add("1.pdf");
    await world.advance(45);
    lead.over = code;
    await world.advance(5000);
    expect(me.uploads).toEqual([]);
    expect(me.tab.state.phase).toBe("welcome");
    expect(me.puts).toBe(0);
  });

  it("a switched-off channel stops the files too", async () => {
    await me.start();
    add("1.pdf");
    await world.advance(45);
    world.api.business.enabled = false;
    await world.advance(5000);
    expect(me.tab.state.phase).toBe("hidden");
    expect(me.uploads).toEqual([]);
    expect(me.puts).toBe(0);
  });

  it("leaves nothing running when the chat is taken away", async () => {
    await me.start();
    add("1.pdf");
    await world.advance(45);
    me.media.destroy();
    await world.advance(60_000);
    expect(me.puts).toBe(0);
    expect(count("POST /messages")).toBe(0);
  });
});

describe("the page goes away", () => {
  it("cancels at once what is under way, with requests that outlive the page", async () => {
    await me.start();
    files().scannerWorks = false;
    add("1.pdf");
    await world.advance(5000);
    add("2.pdf", "3.pdf", "4.pdf");
    await world.advance(45);
    const before = count("DELETE /uploads/:id");
    me.leave();
    await world.advance(15);
    expect(count("DELETE /uploads/:id") - before).toBe(3);
    expect(me.keptAlive).toEqual(Array(3).fill("DELETE /uploads/:id"));
    expect(me.puts).toBe(0);
    settled();
    // It was only put aside, and comes back
    await world.advance(5000);
    expect(shown()).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf"].map((name) => `${name} UPLOAD_EXPIRED`));
    files().scannerWorks = true;
    for (const name of ["1.pdf", "2.pdf", "3.pdf", "4.pdf"]) retry(name);
    await world.advance(30_000);
    expect(received().sort()).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf"]);
    settled();
  });

  it("cancels a reservation whose answer comes after the chat is gone", async () => {
    await me.start();
    add("1.pdf");
    await world.advance(15);
    expect(files().uploads).toHaveLength(1);
    me.media.destroy();
    await world.advance(1000);
    settled();
  });

  it("never cancels a file whose message is on its way", async () => {
    await me.start();
    add("1.pdf");
    await world.advance(2000);
    world.lose("response", "POST /messages", 2);
    await world.advance(1500);
    expect(me.uploads).toEqual([]);
    me.media.destroy();
    await world.advance(10_000);
    expect(count("DELETE /uploads/:id")).toBe(0);
    expect(received()).toEqual(["1.pdf"]);
  });
});

describe("files that go down with their conversation", () => {
  const unsent = () => me.media.uploads.getState().unsent;

  it.each(["CONVERSATION_EXPIRED", "CONVERSATION_REVOKED"] as const)("%s: their number is told", async (code) => {
    const lead = await me.start();
    files().verdicts.set("1.pdf", "FILE_UNSAFE");
    add("1.pdf", "2.pdf", "3.pdf");
    files().scanMs = 60_000;
    await world.advance(5000);
    expect(unsent()).toBe(0);
    world.api.end(lead, code);
    await world.advance(1000);
    expect(me.uploads).toEqual([]);
    expect(unsent()).toBe(3);
    expect(MEDIA_TEXT.unsent(3)).toBe("3 files were not sent");
    expect(MEDIA_TEXT.unsent(1)).toBe("1 file was not sent");
    me.media.uploads.dismissUnsent();
    expect(unsent()).toBe(0);
  });

  it("a file whose message was not accepted counts too, one that was does not", async () => {
    const lead = await me.start();
    add("1.pdf");
    await world.advance(10_000);
    expect(received()).toEqual(["1.pdf"]);
    world.lose("request", "POST /messages", 6);
    add("2.pdf");
    await world.advance(5000);
    expect(me.uploads).toEqual([]);
    world.api.end(lead, "CONVERSATION_EXPIRED");
    await world.advance(1000);
    expect(unsent()).toBe(1);
  });

  it("a reset tells it as well, and nothing is told when there was nothing", async () => {
    await me.start();
    me.tab.chat.reset();
    expect(unsent()).toBe(0);
    me.tab.chat.send("Again");
    await world.advance(1000);
    add("1.pdf", "2.pdf");
    await world.advance(45);
    me.tab.chat.reset();
    expect(unsent()).toBe(2);
  });
});

it("the secret and the widget key never reach the storage or an address", async () => {
  const lead = await me.start();
  const put = files().put.bind(files());
  const addresses: string[] = [];
  files().put = (url, headers, size) => {
    addresses.push(url, JSON.stringify(headers));
    return put(url, headers, size);
  };
  add("a.pdf");
  await world.advance(10_000);
  expect(addresses).toHaveLength(2);
  const all = [...addresses, ...world.api.requests.map(({ path }) => path)].join();
  expect(all).not.toContain(lead.secret);
  expect(all).not.toContain("wc_7kP9mX2q");
});
