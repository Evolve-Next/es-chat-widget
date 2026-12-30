// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { FakeLead } from "../../../webchat/fake-api";
import { MediaTab, pdf } from "../../../webchat/media-world";
import { seeded, World } from "../../../webchat/world";

/**
 * Five files, a microphone and some pictures on the screen, and everything that can go wrong, in an order that nobody
 * chose. A failure names its seed: run only that one with WEBCHAT_SEED=<seed>. WEBCHAT_SEEDS=<count> runs more of them, from
 * WEBCHAT_FIRST on.
 */
const { WEBCHAT_SEED, WEBCHAT_SEEDS, WEBCHAT_FIRST } = (
  globalThis as unknown as { process: { env: Record<string, string> } }
).process.env;
const SEEDS = WEBCHAT_SEED
  ? [Number(WEBCHAT_SEED)]
  : Array.from({ length: Number(WEBCHAT_SEEDS ?? 200) }, (_, index) => Number(WEBCHAT_FIRST ?? 1) + index);
const STEPS = 40;

const run = async (seed: number) => {
  const random = seeded(seed);
  const chance = (probability: number) => random() < probability;
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const world = new World({ random, latency: () => 1 + Math.floor(random() * 200) });
  const { api } = world;
  const me = new MediaTab(world);
  const { uploads, voice, files } = me.media;
  const problems: string[] = [];
  const trace: string[] = [];
  const say = (text: string) => problems.push(`${text} at ${world.clock.time}`);

  /** The conversation that each file was meant for, and whether it still has to arrive. */
  const chosen = new Map<string, { lead: FakeLead; isExcused: boolean }>();
  const viewers = new Set<() => void>();
  let made = 0;

  const lead = () => api.leads.filter(({ over }) => !over).pop();
  const begin = async () => {
    me.tab.chat.open();
    me.tab.chat.send(`Hello ${++made}`);
    await world.advance(5000);
  };
  const excuse = (isMine: (name: string) => boolean) => {
    for (const [name, file] of chosen) if (isMine(name)) file.isExcused = true;
  };

  const other = world.tab();
  uploads.subscribe(({ items, pausedUntil }) => {
    if (new Set(items.map(({ key }) => key)).size < items.length) say("a file is there twice");
    if (pausedUntil !== null && pausedUntil < world.clock.time) say("a pause is over and still shown");
  });

  const addFiles = () => {
    const now = lead();
    const secret = me.tab.chat.secret();
    if (!now || now.secret !== secret) return;
    const names = Array.from({ length: pick([1, 2, 5, 5]) }, () => `file-${++made}.pdf`);
    const { keys } = uploads.add(names.map((name) => ({ file: pdf(name) })));
    if (keys.length) for (const name of names) chosen.set(name, { lead: now, isExcused: false });
    if (chance(0.15)) api.files.verdicts.set(pick(names), pick(["FILE_UNSAFE", "PROCESSING_FAILED"]));
  };
  const reset = async (tab: { chat: { reset(): void } }) => {
    excuse(() => true);
    tab.chat.reset();
    if (tab === me.tab && me.uploads.length) say("files are left after a reset");
    if (tab === me.tab && me.voice.open) say("the microphone is open after a reset");
    if (tab === me.tab && me.urls.size) say("a blob: address is left after a reset");
    await world.advance(pick([0, 5, 300]));
    await begin();
  };

  const actions: [number, string, () => unknown][] = [
    [8, "add", addFiles],
    [
      5,
      "cancel",
      () => {
        if (!me.uploads.length) return;
        const { key, name } = pick(me.uploads);
        excuse((file) => file === name);
        uploads.cancel(key);
      },
    ],
    [3, "retry", () => me.uploads.forEach(({ key, canRetry }) => canRetry && uploads.retry(key))],
    [
      8,
      "lose",
      () =>
        world.lose(
          pick(["request", "response"]),
          pick([
            "POST /uploads",
            "POST /uploads/:id/complete",
            "GET /uploads/:id",
            "DELETE /uploads/:id",
            "PUT storage",
          ]),
          pick([1, 1, 2, 6]),
        ),
    ],
    [2, "lose file", () => world.lose("response", pick(["GET /files/:id", "POST /messages"]))],
    [2, "refuse", () => api.refuseNext("POST /uploads", pick(["UPLOAD_UNAVAILABLE", "SERVICE_UNAVAILABLE"]))],
    [1, "scanner", () => (api.files.scannerWorks = !api.files.scannerWorks)],
    [1, "write once", () => (api.files.isWriteOnce = !api.files.isWriteOnce)],
    [1, "stall", () => (me.stalls = !me.stalls)],
    [1, "outage", () => (world.isUp = !world.isUp)],
    [2, "offline", () => me.tab.goOffline()],
    [3, "online", () => me.tab.goOnline()],
    [1, "off", () => (api.business.takesUploads = false)],
    [2, "on", () => (api.business.takesUploads = true)],
    [1, "leave", () => me.leave()],
    [1, "minimise", () => me.tab.chat.minimise()],
    [2, "open", () => me.tab.chat.open()],
    [2, "ask", () => me.tab.chat.checkAvailability()],
    [3, "record", () => (chance(0.8) ? (me.voice.permission = "granted") : null, voice.start())],
    [1, "deny", () => me.voice.answer("NotAllowedError")],
    [2, "stop", () => voice.stop()],
    [2, "discard", () => voice.discard()],
    [2, "send voice", () => voice.send()],
    [
      3,
      "view",
      () => {
        const media = lead()?.messages.flatMap(({ document }) => (document as { id: string } | undefined)?.id ?? []);
        if (media?.length) viewers.add(files.view({ id: pick(media), available: true }, () => {}));
      },
    ],
    [2, "close", () => (viewers.forEach((close) => close()), viewers.clear())],
    [1, "reset", () => reset(me.tab)],
    [0.5, "reset elsewhere", () => reset(other)],
  ];
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);

  await begin();
  addFiles();
  for (let step = 0; step < STEPS; step++) {
    let ticket = random() * total;
    const [, name, act] = actions.find(([weight]) => (ticket -= weight) < 0) ?? actions[0]!;
    trace.push(
      `${world.clock.time}: ${name} | ${me.uploads.map((item) => `${item.name} ${item.failure ?? item.state}`)}`,
    );
    await act();
    await world.advance(pick([0, 5, 50, 200, 1000, 5000, 30_000]));
  }

  // Everything works again, and the Visitor sends what is left
  world.heal();
  api.files.scannerWorks = true;
  api.files.isWriteOnce = me.stalls = false;
  api.business.takesUploads = true;
  me.tab.goOnline();
  me.tab.chat.open();
  me.tab.chat.checkAvailability();
  await world.advance(120_000);
  for (let round = 0; round < 2; round++) {
    for (const { key, canRetry } of me.uploads) if (canRetry) uploads.retry(key);
    for (const { key, canRetry } of me.tab.state.items) if (canRetry) me.tab.chat.retry(key);
    await world.advance(180_000);
  }

  const delivered = api.leads.flatMap((from) =>
    from.messages.flatMap(({ document }) => {
      const { filename } = (document ?? {}) as { filename?: string };
      return filename ? [{ from, filename }] : [];
    }),
  );
  const names = delivered.map(({ filename }) => filename);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice) problems.push(`${twice} was sent twice`);
  for (const { from, filename } of delivered) {
    if (chosen.get(filename)!.lead !== from) problems.push(`${filename} reached another conversation`);
  }
  // The API may refuse the message itself, after uploads were switched off: then the chat shows it as failed
  const refused = me.tab.state.items.flatMap(({ content, status }) => {
    if (status !== "failed" || content.type !== "outgoing" || content.submission.type !== "document") return [];
    return content.submission.document.filename ?? [];
  });
  for (const [name, { isExcused }] of chosen) {
    const isFailed = me.uploads.some((upload) => upload.name === name && upload.state === "failed");
    if (!isExcused && !names.includes(name) && !isFailed && !refused.includes(name)) problems.push(`${name} is lost`);
  }

  // The Visitor gives up the rest
  for (const { key } of me.uploads) uploads.cancel(key);
  voice.discard();
  for (const close of viewers) close();
  await world.advance(60_000);
  const messagesTried = new Set(
    api.requests.flatMap(({ body }) => (body as { document?: { id: string } } | undefined)?.document?.id ?? []),
  );
  for (const upload of api.files.reserved) {
    if (!messagesTried.has(upload.mediaId)) problems.push(`${upload.name} is still reserved (${upload.state})`);
  }
  if (me.uploads.length) problems.push("the list is not empty");
  if (me.puts) problems.push(`${me.puts} transfers are left`);
  if (me.mostPuts > 2) problems.push(`${me.mostPuts} transfers at once`);
  if (me.voice.open) problems.push("the microphone is open");
  if (me.urls.size) problems.push(`${me.urls.size} blob: addresses are left`);
  const clientIds = new Map<string, Set<string>>();
  for (const { body } of api.requests) {
    const { document, client_message_id: id } = (body ?? {}) as {
      document?: { id: string };
      client_message_id: string;
    };
    if (document) clientIds.set(document.id, (clientIds.get(document.id) ?? new Set()).add(id));
  }
  for (const [media, ids] of clientIds) if (ids.size > 1) problems.push(`${media} went into two messages`);
  problems.push(...api.violations);
  return { problems: [...new Set(problems)], trace, delivered: delivered.length };
};

describe("files in any order of events", () => {
  it(`none is lost, sent twice, left behind or mixed up (${SEEDS.length} seeds)`, { timeout: 120_000 }, async () => {
    const failures: string[] = [];
    let delivered = 0;
    for (const seed of SEEDS) {
      const result = await run(seed);
      delivered += result.delivered;
      if (result.problems.length) failures.push(`seed ${seed}: ${result.problems.slice(0, 4).join("; ")}`);
      if (WEBCHAT_SEED && result.problems.length) failures.push(...result.trace);
    }
    expect(failures).toEqual([]);
    // The scenarios are about something, on average
    if (!WEBCHAT_SEED) expect(delivered).toBeGreaterThan(SEEDS.length * 3);
  });
});
