// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ConversationState } from "../../../../src/webchat/conversation";
import type { FakeLead } from "../../../webchat/fake-api";
import type { Tab } from "../../../webchat/world";
import { seeded, World } from "../../../webchat/world";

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
const STEPS = 60;

const items = (state: ConversationState) => state.items.map(({ id, status }) => `${id}/${status}`).join(" ");

const run = async (seed: number) => {
  const random = seeded(seed);
  const chance = (probability: number) => random() < probability;
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const world = new World({ random, latency: () => 1 + Math.floor(random() * 200), locks: chance(0.8) });
  const problems: string[] = [];
  const trace: string[] = [];
  const log = (what: string) => trace.push(`${world.clock.time - 1_798_540_200_000}: ${what}`);

  /** Texts, and since when nobody promises them any more. */
  const written = new Map<string, { at: number; tab: Tab; isExcused: boolean }>();
  const resets: { at: number; lead: FakeLead }[] = [];
  let endings = 0;

  const watch = (tab: Tab) => {
    const number = tabs.indexOf(tab);
    let last = "";
    const check = (state: ConversationState) => {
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
        if (leads.has(lead) && world.clock.time > at + 1) say("a conversation shows after its reset");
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

  const tabs = [world.tab(), world.tab()];
  for (const tab of tabs) {
    watch(tab);
    if (chance(0.8)) tab.chat.open();
  }
  const suspended = new Set<Tab>();
  /** The page is gone: with it what was only in its memory. */
  const leave = (tab: Tab) => {
    for (const draft of tab.state.ended?.drafts ?? []) written.get(draft)!.isExcused = true;
    for (const text of written.values())
      if (text.tab === tab && world.clock.time - text.at < 250) text.isExcused = true;
  };
  const current = () => world.api.leads.filter(({ over }) => !over).pop();
  const awake = () => tabs.filter((tab) => !suspended.has(tab));

  let count = 0;
  const actions: [number, string, () => void][] = [
    [
      10,
      "send",
      () => {
        const tab = pick(awake());
        const text = `text ${++count}`;
        const hadEnded = tab.state.ended !== null;
        if (tab.chat.send(text) || hadEnded) written.set(text, { at: world.clock.time, tab, isExcused: false });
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
        tab.reload();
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
        tab.close(true);
        const next = world.tab();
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
        const lead = current();
        for (const text of written.values()) text.isExcused = true;
        pick(awake()).chat.reset();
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
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);

  for (let step = 0; step < STEPS; step++) {
    let ticket = random() * total;
    const [, name, act] = actions.find(([weight]) => (ticket -= weight) < 0) ?? actions[0]!;
    log(name);
    act();
    await world.advance(pick([0, 1, 5, 20, 100, 500, 2000, 8000]));
  }

  // Everything works again, and the Visitor looks at both tabs
  world.heal();
  for (const tab of suspended) tab.resume();
  for (const tab of tabs) {
    tab.goOnline();
    tab.show();
    tab.chat.open();
  }
  await world.advance(120_000);
  for (const tab of tabs) {
    if (tab.state.ended) tab.chat.confirmNewChat();
    await world.advance(5000);
  }
  for (const tab of tabs) for (const { key, canRetry } of tab.state.items) if (canRetry) tab.chat.retry(key);
  await world.advance(120_000);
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
    const twice = textsOf(lead).find((text, index, all) => all.indexOf(text) !== index);
    if (twice) problems.push(`"${twice}" is stored twice`);
  }
  const texts = world.api.leads.flatMap(textsOf);
  for (const [text, { isExcused }] of written) {
    if (!isExcused && !texts.includes(text)) problems.push(`"${text}" is lost`);
  }
  const lead = current();
  for (const tab of tabs) {
    const expected = lead?.messages.map(({ id }) => id) ?? [];
    const shown = tab.state.items.map(({ id }) => id);
    if (shown.join() !== expected.join()) problems.push(`shows ${shown.join()} and not ${expected.join()}`);
    if (lead && tab.state.connection !== "live") problems.push(`is ${tab.state.connection}`);
  }
  if (world.api.leads.length > endings + 1) problems.push(`${world.api.leads.length} Leads after ${endings} endings`);
  const secretOf = new Map<string, string>();
  for (const { method, body, headers } of world.api.requests) {
    if (method !== "POST") continue;
    const { client_message_id: id } = body as { client_message_id: string };
    if ((secretOf.get(id) ?? headers.authorization) !== headers.authorization) {
      problems.push(`${id} went into two conversations`);
    }
    secretOf.set(id, headers.authorization!);
  }
  problems.push(...world.api.violations);
  return { problems: [...new Set(problems)], trace, messages: texts.length };
};

describe("two tabs in any order of events", () => {
  it(`lose nothing, repeat nothing and mix nothing (${SEEDS.length} seeds)`, { timeout: 120_000 }, async () => {
    const failures: string[] = [];
    let messages = 0;
    for (const seed of SEEDS) {
      const result = await run(seed);
      messages += result.messages;
      if (result.problems.length) failures.push(`seed ${seed}: ${result.problems.slice(0, 4).join("; ")}`);
      if (WEBCHAT_SEED) console.info(result.trace.join("\n"));
    }
    expect(failures).toEqual([]);
    // The scenarios are about something
    expect(messages).toBeGreaterThan(SEEDS.length * 5);
  });
});
