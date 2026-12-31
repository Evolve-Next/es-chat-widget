// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ConversationState } from "../../../../src/webchat/conversation";
import type { FakeLead, ServerSocket } from "../../../webchat/fake-api";
import { examples, NO_ROUTE } from "../../../webchat/fake-api";
import type { Tab } from "../../../webchat/world";
import { KEY, ORIGIN, seeded, World } from "../../../webchat/world";

/**
 * Two tabs, and everything that can go wrong, in an order that nobody chose. A failure names its seed: run only that one
 * with WEBCHAT_SEED=<seed>. WEBCHAT_SEEDS=<count> runs more of them, from WEBCHAT_FIRST on.
 */
const { WEBCHAT_SEED, WEBCHAT_SEEDS, WEBCHAT_FIRST } = (
  globalThis as unknown as { process: { env: Record<string, string> } }
).process.env;
const SEEDS = WEBCHAT_SEED
  ? [Number(WEBCHAT_SEED)]
  : Array.from({ length: Number(WEBCHAT_SEEDS ?? 200) }, (_, index) => Number(WEBCHAT_FIRST ?? 1) + index);
const STEPS = 80;
const MODE = (globalThis as unknown as { process: { env: Record<string, string> } }).process.env.WEBCHAT_MODE ?? "";

const items = (state: ConversationState) => state.items.map(({ id, status }) => `${id}/${status}`).join(" ");

const SECOND_KEY = "wc_second";
const GUEST_KEY = "wc_other";
/** Longer than it takes to notice that another tab is gone: it can have asked for 30 s after a wait of 20 s. */
const NOTICED_MS = 51_000;

/**
 * @param isHostile a website that clears or fills the storage and has the chat of a second business, and a business that
 *   uses two widget keys and switches Web chat off and on
 */
const run = async (seed: number, isHostile = false) => {
  const random = seeded(seed);
  const chance = (probability: number) => random() < probability;
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const storageLag = chance(0.5) ? Math.floor(random() * 40) : 0;
  const world = new World({
    random,
    latency: () => 1 + Math.floor(random() * 200),
    locks: chance(0.8),
    storageLag,
  });
  const problems: string[] = [];
  const trace: string[] = [];
  const log = (what: string) => trace.push(`${world.clock.time - 1_798_540_200_000}: ${what}`);

  /** Texts, and since when nobody promises them any more. */
  const written = new Map<string, { at: number; tab: Tab; isExcused: boolean }>();
  const isScoped = isHostile && chance(0.5);
  /** Each tab can have a conversation of its own: the storage was full, or two keys did not know of each other. */
  let isSplit = false;
  let wasFull = false;
  let clearedAt = -Infinity;
  let crashedAt = -Infinity;
  let resetAt = -Infinity;
  const resets: { at: number; lead: FakeLead }[] = [];
  let endings = 0;
  /** Other tabs of this conversation, of which only the sockets matter: they take the places. */
  const crowd: ServerSocket[] = [];

  const watch = (tab: Tab) => {
    const number = tabs.indexOf(tab);
    const { chat } = tab;
    let last = "";
    const check = (state: ConversationState) => {
      // The last words of a page that is gone: nobody sees it any more
      if (tab.chat !== chat) return;
      if (WEBCHAT_SEED) {
        const line = `  tab ${number}: ${state.phase} ${tab.texts.join(" | ")} ${state.ended ? JSON.stringify(state.ended) : ""}`;
        if (line !== last) log((last = line));
      }
      const say = (text: string) => problems.push(`${text} at ${world.clock.time}`);
      const keys = state.items.map(({ key }) => key);
      if (new Set(keys).size < keys.length) say("a message is shown twice");
      const ids = state.items.flatMap(({ id }) => id ?? []);
      if (new Set(ids).size < ids.length) say("an ID is shown twice");
      const leads = new Set(ids.map((id) => world.api.leads.find((lead) => lead.messages.some((m) => m.id === id))));
      if (leads.size > 1) say("two conversations are mixed");
      for (const { at, lead } of resets) {
        // The others hear of it a moment later
        if (leads.has(lead) && world.clock.time > at + storageLag + 20) say("a conversation shows after its reset");
      }
      const [lead] = leads;
      const accepted = state.items.filter(({ status, id }) => id && !(status === "sent" && isLocal(tab, id)));
      const order = accepted.map(({ id }) => lead?.messages.findIndex((message) => message.id === id) ?? -1);
      if (order.some((position, index) => index > 0 && position < order[index - 1]!)) say("the order is wrong");
      if (order.some((position, index) => index > 0 && position !== order[index - 1]! + 1)) {
        say(`a message is missing: ${items(state)}`);
      }
    };
    check(tab.state);
    tab.chat.subscribe(check);
  };
  /** Accepted a moment ago and not yet in the conversation itself: stands at the end until then. */
  const isLocal = (tab: Tab, id: string) => {
    const { items } = tab.state;
    const index = items.findIndex((item) => item.id === id);
    return items.slice(index).every(({ sender }) => sender === "visitor");
  };

  const scope = isScoped ? "biz_ours" : undefined;
  if (isHostile) {
    world.api.business.keys = [KEY, SECOND_KEY];
    world.api.addBusiness([GUEST_KEY], [ORIGIN]);
  }
  const isMixed = isHostile && isScoped && MODE === "mixed";
  const scopeNow = () => (isMixed && chance(0.4) ? undefined : scope);
  const tabs = [world.tab({ scope: scopeNow() }), world.tab({ scope: scopeNow() })];
  const resetSecrets = new Set<string>();
  /** The chat of the other business. Its texts are its own, and so is its conversation. */
  const guest = isHostile ? world.tab({ widgetKey: GUEST_KEY, scope: isScoped ? "biz_guest" : undefined }) : null;
  const keepApart = () => {
    const wordsOf = ({ state }: Tab) => [
      ...state.items.map(({ content }) => (content as { text: string }).text),
      ...(state.ended?.drafts ?? []),
    ];
    if (guest && wordsOf(guest).some((text) => !text.startsWith("guest"))) problems.push("the guest sees our texts");
    if (guest && tabs.some((tab) => wordsOf(tab).some((text) => text.startsWith("guest")))) {
      problems.push("we see the texts of the guest");
    }
  };
  for (const tab of tabs) {
    watch(tab);
    if (chance(0.8)) tab.chat.open();
  }
  if (WEBCHAT_SEED) {
    world.onWrite = (by, key, value) => {
      const { submission, owner, leaseUntil } = JSON.parse(value ?? "{}") as Record<string, unknown>;
      const what = submission
        ? `${JSON.stringify(submission)} of ${owner as string} until ${leaseUntil as number}`
        : value;
      log(`    tab ${tabs.indexOf(by)} writes ${key.slice(11)}: ${what && what.slice(0, 160)}`);
    };
  }
  const suspended = new Set<Tab>();
  /** The page is gone: with it what was only in its memory. */
  const leave = (tab: Tab) => {
    for (const draft of tab.state.ended?.drafts ?? []) written.get(draft)!.isExcused = true;
    for (const text of written.values())
      if (text.tab === tab && world.clock.time - text.at < 250) text.isExcused = true;
    // Then the page was the only place that had them
    // Or it waits for a key that no page has any more
    if (!isSplit && world.clock.time - clearedAt > NOTICED_MS) return;
    for (const text of written.values()) if (text.tab === tab || text.at < clearedAt) text.isExcused = true;
    for (const { content, status } of tab.state.items) {
      const text = written.get((content as { text: string }).text);
      if (text && (status === "sending" || status === "failed")) text.isExcused = true;
    }
  };
  const ours = () => world.api.leads.filter(({ business }) => business === world.api.business);
  const current = () =>
    ours()
      .filter(({ over, secret }) => !over && !isReset(secret))
      .pop();
  const isReset = (secret: string) =>
    [...world.storage].some(([key, value]) => key.includes(":revoke:") && value.includes(secret));
  const leadOf = (tab: Tab) => {
    const ids = tab.state.items.flatMap(({ id }) => id ?? []);
    return ours().find(({ messages }) => messages.some(({ id }) => ids.includes(id)));
  };
  const awake = () => tabs.filter((tab) => !suspended.has(tab));

  let count = 0;
  const actions: [number, string, () => void][] = [
    [
      10,
      "send",
      () => {
        const tab = pick(awake());
        const text = `text ${++count}`;
        const isTaken = tab.chat.send(text) !== null || tab.state.ended?.drafts.includes(text);
        if (isTaken) {
          // Not yet heard of a reset in the other tab: that takes this text along
          const isTooLate = world.clock.time - resetAt <= storageLag + 20;
          written.set(text, { at: world.clock.time, tab, isExcused: isTooLate });
        }
      },
    ],
    [6, "say", () => void (current() && world.api.say(current()!, `reply ${++count}`))],
    [3, "open", () => pick(awake()).chat.open()],
    [2, "minimise", () => pick(awake()).chat.minimise()],
    [2, "hide", () => pick(awake()).hide()],
    [3, "show", () => pick(awake()).show()],
    [2, "offline", () => pick(awake()).goOffline()],
    [3, "online", () => pick(awake()).goOnline()],
    [4, "lose request", () => world.lose("request", pick(["POST /messages", "POST /conversations", "GET /events"]))],
    [
      4,
      "lose response",
      () => world.lose("response", pick(["POST /messages", "POST /conversations", "GET /messages"])),
    ],
    [2, "refuse", () => world.api.refuseNext(pick(["POST /messages", "GET /conversation"]), "SERVICE_UNAVAILABLE", 2)],
    [3, "disconnect", () => void (current() && world.api.disconnect(current()!))],
    [2, "replace", () => void (current() && world.api.replace(current()!))],
    [
      1,
      "crowd",
      () => {
        const lead = current();
        for (let index = 0; lead && index < 5; index++) {
          const auth = { widget_key: KEY, visitor_secret: lead.secret };
          const socket = world.api.connect(auth, ORIGIN, { frame() {}, closed() {} });
          if ("receive" in socket) crowd.push(socket as ServerSocket);
        }
      },
    ],
    [1, "crowd leaves", () => crowd.splice(0).forEach((socket) => socket.close())],
    [1, "deaf", () => void (world.api.isDeaf = !world.api.isDeaf)],
    [3, "type", () => pick(awake()).chat.typing(chance(0.7))],
    [
      2,
      "minimise and open",
      () => {
        const tab = pick(awake());
        for (let index = 0; index < 4; index++) {
          tab.chat.minimise();
          tab.chat.open();
        }
      },
    ],
    [
      2,
      "no route",
      () => {
        const routes = ["GET /conversation", "GET /messages", "GET /events", "GET /availability", "GET /unread"];
        const route = pick([...routes, "POST /messages", "POST /conversations", "DELETE /conversation"]);
        world.api.refuseNext(route, NO_ROUTE, pick([1, 2, 8]));
      },
    ],
    [1, "sockets", () => void (world.socketsWork = !world.socketsWork)],
    [1, "outage", () => void (world.isUp = !world.isUp)],
    [1, "cursors", () => world.api.expireCursors(pick(["events", "messages"]))],
    [2, "older", () => pick(awake()).chat.loadOlder()],
    [
      2,
      "view",
      () => {
        const tab = pick(awake());
        const id = tab.state.items.filter(({ sender }) => sender === "business").pop()?.id;
        if (id) tab.chat.markViewed(id);
      },
    ],
    [
      2,
      "reload",
      () => {
        const tab = pick(awake());
        leave(tab);
        tab.reload(isMixed ? { scope: scopeNow() } : {});
        watch(tab);
        if (chance(0.7)) tab.chat.open();
      },
    ],
    [
      1,
      "crash",
      () => {
        const tab = pick(awake());
        leave(tab);
        crashedAt = world.clock.time;
        tab.close(true);
        const next = world.tab({ scope: scopeNow(), widgetKey: tab.widgetKey });
        tabs.splice(tabs.indexOf(tab), 1, next);
        watch(next);
        next.chat.open();
      },
    ],
    [
      1,
      "suspend",
      () => {
        if (suspended.size) return;
        const tab = pick(tabs);
        suspended.add(tab);
        tab.suspend();
      },
    ],
    [
      2,
      "resume",
      () => {
        for (const tab of suspended) tab.resume();
        suspended.clear();
      },
    ],
    [
      1,
      "reset",
      () => {
        const tab = pick(awake());
        // In a split each tab can have a conversation of its own
        const lead = isHostile ? leadOf(tab) : current();
        for (const text of written.values()) text.isExcused = true;
        const secret = tab.chat.secret();
        tab.chat.reset();
        if (secret && [...world.storage].some(([k, v]) => k.includes(":revoke:") && v.includes(secret)))
          resetSecrets.add(secret);
        resetAt = world.clock.time;
        if (lead) resets.push({ at: world.clock.time, lead });
        endings++;
      },
    ],
    [
      0.5,
      "expire",
      () => {
        const lead = current();
        if (!lead) return;
        world.api.end(lead, "CONVERSATION_EXPIRED");
        endings++;
      },
    ],
    [1, "confirm", () => pick(awake()).chat.confirmNewChat()],
  ];
  const hostile: typeof actions = [
    [
      1,
      "clear the storage",
      () => {
        world.clearStorage(pick(awake()));
        clearedAt = world.clock.time;
        // Nobody can give back what a crashed tab wrote before the others noticed, nor show it while switched off
        const isUnseen = clearedAt - crashedAt < NOTICED_MS || !world.api.business.enabled;
        if (isUnseen) for (const text of written.values()) text.isExcused = true;
        endings++;
      },
    ],
    [
      1,
      "fill the storage",
      () => {
        world.isFull = !world.isFull;
        wasFull = isSplit = true;
      },
    ],
    [
      2,
      "other key",
      () => {
        const tab = pick(awake());
        leave(tab);
        if (!isScoped) {
          // What the one key could not send waits for that key
          for (const text of written.values()) text.isExcused = true;
          isSplit = true;
        }
        tab.reload({ widgetKey: pick([KEY, SECOND_KEY]) });
        watch(tab);
        tab.chat.open();
      },
    ],
    [1, "switch", () => void (world.api.business.enabled = !world.api.business.enabled)],
    [3, "guest sends", () => void guest!.chat.send(`guest ${++count}`)],
    [2, "guest opens", () => guest!.chat.open()],
    [1, "guest reloads", () => guest!.reload()],
    [1, "guest confirms", () => guest!.chat.confirmNewChat()],
    [0.5, "guest resets", () => guest!.chat.reset()],
  ];
  if (isHostile) actions.push(...(isMixed ? hostile.filter(([, name]) => /guest|switch/.test(name)) : hostile));
  // Looks away and back quickly
  actions.push([
    2,
    "flicker",
    () => {
      const tab = pick(awake());
      for (let i = 0; i < 10; i++) {
        tab.hide();
        tab.show();
      }
    },
  ]);
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);

  for (let step = 0; step < STEPS; step++) {
    let ticket = random() * total;
    const [, name, act] = actions.find(([weight]) => (ticket -= weight) < 0) ?? actions[0]!;
    log(name);
    act();
    await world.advance(pick([0, 1, 5, 20, 100, 500, 2000, 8000]));
    keepApart();
  }

  // Everything works again, and the Visitor looks at both tabs
  world.heal();
  world.api.isDeaf = false;
  for (const socket of crowd) socket.close();
  await world.advance(1000);
  world.api.business.enabled = true;
  for (const tab of suspended) tab.resume();
  for (const tab of tabs) {
    tab.goOnline();
    tab.hide();
    tab.show();
    tab.chat.open();
  }
  if (isHostile) await world.advance(1000);
  for (const tab of tabs) {
    if (tab.state.phase !== "hidden") continue;
    leave(tab);
    tab.reload();
    watch(tab);
    tab.chat.open();
  }
  await world.advance(120_000);
  for (const tab of tabs) {
    if (tab.state.ended) tab.chat.confirmNewChat();
    await world.advance(5000);
  }
  for (const tab of tabs) for (const { key, canRetry } of tab.state.items) if (canRetry) tab.chat.retry(key);
  await world.advance(120_000);
  // The conversation may have expired behind a text that waited until now
  for (const tab of tabs) {
    if (tab.state.ended) tab.chat.confirmNewChat();
    await world.advance(5000);
  }
  for (const tab of tabs) {
    while (tab.state.hasOlder) {
      tab.chat.loadOlder();
      await world.advance(1000);
    }
  }

  // Once per conversation. A text whose acknowledgement was lost before the conversation expired can be in the next one
  // too: nobody could tell that it had arrived, and the Visitor said to send it
  const textsOf = ({ messages }: FakeLead) => messages.map(({ text }) => (text as { body: string }).body);
  for (const lead of world.api.leads) {
    // Who took a text over in a full storage could not tell the others: both ask their Visitor in the end
    if (wasFull) continue;
    // Without locks two tabs can offer the text of a third one, if they do so within the lag of the storage
    if (!world.locks && storageLag) continue;
    const twice = textsOf(lead).find((text, index, all) => all.indexOf(text) !== index);
    if (twice) problems.push(`"${twice}" is stored twice`);
  }
  // Invariants of the re-check
  for (const tab of tabs) if (tab.state.ended) problems.push("the notice cannot be left");
  const wasCleared = clearedAt > 0;
  for (const secret of resetSecrets) {
    const lead = world.api.leads.find((l) => l.secret === secret);
    // Without a scope an unfinished reset waits for its old key: a known limit
    if (isSplit && !isScoped && isReset(secret)) continue;
    if (!wasFull && !wasCleared && lead && !lead.over) problems.push("a reset never reached the API");
  }
  for (const key of world.storage.keys())
    // The same limit
    if (/:(revoke|end):/.test(key) && !wasFull && !(key.includes(":revoke:") && isSplit && !isScoped))
      problems.push(`left ${key.slice(0, 30)}`);
  if (!isSplit && !wasCleared && tabs[0]!.chat.secret() !== tabs[1]!.chat.secret()) problems.push("two identities");
  for (const tab of tabs) {
    const secret = tab.chat.secret();
    if (secret && world.api.leads.find((l) => l.secret === secret)?.over)
      problems.push("secret of an old conversation");
  }
  const before = { ran: world.clock.ran, requests: world.api.requests.length };
  await world.advance(300_000);
  if (world.clock.ran - before.ran > 600) problems.push(`${world.clock.ran - before.ran} timers in 5 quiet minutes`);
  if (world.api.requests.length - before.requests > 60)
    problems.push(`${world.api.requests.length - before.requests} requests in 5 quiet minutes`);
  const texts = world.api.leads.flatMap(textsOf);
  for (const [text, { isExcused }] of written) {
    if (!isExcused && !texts.includes(text)) problems.push(`"${text}" is lost`);
  }
  const lead = current();
  for (const tab of tabs) {
    const shown = tab.state.items.map(({ id }) => id);
    // After the website cleared the storage, nobody comes back to the conversation that was there
    if (isHostile && !shown.length && tab.state.phase === "welcome" && (isSplit || clearedAt > 0)) continue;
    const own = isSplit ? leadOf(tab) : lead;
    const expected = own?.messages.map(({ id }) => id) ?? [];
    if (shown.join() !== expected.join()) problems.push(`shows ${shown.join()} and not ${expected.join()}`);
    if (lead && tab.state.connection !== "live") problems.push(`is ${tab.state.connection}`);
  }
  if (!isSplit && ours().length > endings + 1) problems.push(`${ours().length} Leads after ${endings} endings`);
  keepApart();
  for (const theirs of world.api.leads) {
    if (textsOf(theirs).some((text) => text.startsWith("guest") === ours().includes(theirs))) {
      problems.push("a text went to the wrong business");
    }
    // Without a scope nobody can know, so there the API is asked
    const isKeyOf = (key: string) => theirs.business.keys.includes(key);
    // A page without the scope may ask GET /conversation once (contract 1.4.0), and nothing else
    const isTried = ({ headers, method, path }: (typeof world.api.requests)[number]) =>
      !(isMixed && method === "GET" && path.endsWith("/conversation")) &&
      headers.authorization === `Bearer ${theirs.secret}` &&
      !isKeyOf(headers["x-widget-key"]!);
    if (isScoped && world.api.requests.some(isTried)) problems.push("a secret went to the wrong business");
  }
  const secretOf = new Map<string, string>();
  for (const { method, body, headers } of world.api.requests) {
    if (method !== "POST") continue;
    const { client_message_id: id } = body as { client_message_id: string };
    // With a full storage each tab has a conversation of its own, and "retry" in both sends the text in both
    if (!wasFull && (secretOf.get(id) ?? headers.authorization) !== headers.authorization) {
      problems.push(`${id} went into two conversations`);
    }
    secretOf.set(id, headers.authorization!);
  }
  // What the Visitor reads reaches the API, whatever it did not hear before
  for (const tab of tabs) {
    const id = tab.state.items.filter(({ sender }) => sender === "business").pop()?.id;
    if (id) tab.chat.markViewed(id);
    await world.advance(5000);
    const receipts = leadOf(tab)?.receipts.visitor;
    if (id && (receipts?.read !== id || receipts.delivered !== id)) problems.push(`${id} was read, and nobody knows`);
    if (tab.state.unreadCount) problems.push(`${tab.state.unreadCount} unread after all was read`);
    if (tab.socketsMost > 1) problems.push(`${tab.socketsMost} sockets at the same time`);
  }
  if (world.api.ignored.length) problems.push(`the API ignored ${world.api.ignored.length} events`);
  problems.push(...world.api.violations);
  return { problems: [...new Set(problems)], trace, messages: texts.length };
};

describe("two tabs in any order of events", () => {
  it.each([
    ["on a quiet website", false],
    ["on a website that gets in the way", true],
  ])(
    `%s: lose nothing, repeat nothing and mix nothing (${SEEDS.length} seeds)`,
    { timeout: 400_000 },
    async (_, isHostile) => {
      const failures: string[] = [];
      let messages = 0;
      for (const seed of SEEDS) {
        const result = await run(seed, isHostile);
        messages += result.messages;
        if (result.problems.length) failures.push(`seed ${seed}: ${result.problems.slice(0, 4).join("; ")}`);
        if (WEBCHAT_SEED) console.info(result.trace.join("\n"));
      }
      expect(failures).toEqual([]);
      // The scenarios are about something
      expect(messages).toBeGreaterThan(SEEDS.length * 5);
    },
  );
});

it(
  "a Visitor keeps ordered history, reactions, availability and the shared badge across slow replies",
  { timeout: 400_000 },
  async () => {
    for (const seed of SEEDS) {
      const random = seeded(seed);
      const delay = () => 100 + Math.floor(random() * 500);
      const world = new World({ random });
      const tab = world.tab();
      tab.chat.send("First");
      await world.advance(500);
      const lead = world.api.lead;
      tab.reload();
      tab.chat.open();
      await world.advance(11 + Math.floor(random() * 18));
      const burst = 31 + Math.floor(random() * 36);
      for (let i = 0; i < burst; i++) world.api.say(lead, String(i));
      await world.advance(2000);
      const ids = () => tab.state.items.map(({ id }) => id);
      expect(ids(), String(seed)).toEqual(lead.messages.slice(1).map(({ id }) => id));

      // The page with the first message is the one that is slow
      for (let left = lead.messages.length - 30; left > 30; left -= 30) {
        tab.chat.loadOlder();
        await world.advance(100);
      }
      tab.chat.loadOlder();
      world.latency = delay;
      await world.advance(12);
      world.latency = () => 10;
      const first = lead.messages[0]!.id;
      const last = random() < 0.5 ? "👍" : "🙏";
      world.api.react(lead, first, "❤️");
      await world.advance(Math.floor(random() * 150));
      world.api.react(lead, first, last);
      await world.advance(800);
      expect(ids(), String(seed)).toEqual(lead.messages.map(({ id }) => id));
      expect(tab.state.items[0]!.reactions.business, String(seed)).toBe(last);

      world.api.business.isAvailable = false;
      tab.chat.checkAvailability();
      world.latency = delay;
      await world.advance(12);
      world.latency = () => 10;
      world.api.business.isAvailable = true;
      if (random() < 0.5) tab.chat.checkAvailability();
      else
        world.api.signal(lead, {
          event: "availability.changed",
          data: examples("availability").decision_example!.payload,
        });
      await world.advance(800);
      expect(tab.state.isAvailable, String(seed)).toBe(true);

      // Let the next minimised tab poll immediately.
      await world.advance(30_000);
      const other = world.tab();
      await world.advance(1);
      world.latency = delay;
      await world.advance(12);
      world.latency = () => 10;
      if (random() < 0.5) tab.chat.markViewed(lead.messages.at(-1)!.id);
      else world.api.say(lead, "More");
      await world.advance(800);
      expect(other.state.unreadCount, String(seed)).toBe(world.api.unread(lead));
      expect(world.api.violations).toEqual([]);
    }
  },
);

it(
  "a chat of more than a page, opened, reopened, with a gap and own text: complete and in order",
  { timeout: 60_000 },
  async () => {
    for (let wait = 11; wait < 45; wait++) {
      const world = new World();
      const tab = world.tab();
      tab.chat.send("Hello");
      await world.advance(500);
      const lead = world.api.lead;
      tab.reload();
      tab.chat.open();
      await world.advance(wait);
      tab.chat.send("Mine");
      for (let i = 0; i < 70; i++) world.api.say(lead, `a${i}`);
      await world.advance(wait % 7);
      tab.chat.minimise();
      await world.advance(wait % 5);
      tab.chat.open();
      void tab.chat.loadOlder();
      await world.advance(12);
      world.api.say(lead, "late");
      void tab.chat.loadOlder();
      await world.advance(8000);
      for (let i = 0; i < 5; i++) {
        void tab.chat.loadOlder();
        await world.advance(200);
      }
      expect(
        tab.state.items.map(({ id }) => id),
        String(wait),
      ).toEqual(lead.messages.map(({ id }) => id));
      expect(tab.state.unreadCount, String(wait)).toBe(world.api.unread(lead));
    }
  },
);
