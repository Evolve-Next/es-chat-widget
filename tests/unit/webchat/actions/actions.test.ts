// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import messages from "../../../../contract/webchat/v1/fixtures/visitor/messages.json";
import type { Actions } from "../../../../src/webchat/actions";
import { choiceTitle, createActions, visibleItems } from "../../../../src/webchat/actions";
import type { ChatItem } from "../../../../src/webchat/conversation";
import type { FakeLead } from "../../../webchat/fake-api";
import { without } from "../../../webchat/fake-api";
import type { Tab } from "../../../webchat/world";
import { World } from "../../../webchat/world";

let world: World;
let me: Tab;
let lead: FakeLead;
let actions: Actions;

beforeEach(async () => {
  world = new World();
  me = world.tab();
  actions = createActions(me.chat);
  me.chat.open();
  me.chat.send("Hello");
  await world.advance(1000);
  lead = world.api.lead;
});
afterEach(() => expect(world.api.violations).toEqual([]));

/** The business sends one of the pinned prompts. */
const ask = async (name: "buttons" | "list" | "date_picker" | "csat" | "text") => {
  const { id } = world.api.say(lead, without(messages[name], "id", "sender", "created_at"));
  await world.advance(100);
  return id;
};
const itemOf = (id: string, tab = me): ChatItem => tab.state.items.find((item) => item.id === id)!;
const choice = (id: string) => actions.choice(itemOf(id));
const posted = () =>
  world.api.requests
    .filter(({ method, path }) => method === "POST" && path.endsWith("/messages"))
    .map(({ body }) => without(body as Record<string, unknown>, "client_message_id", "context"));
/** The Visitor's answers that the API accepted. */
const answers = () => lead.messages.filter(({ reply_to: to }) => to);

const PROMPTS = [
  ["buttons", "button_reply", "opt_72ad", "Pro"],
  ["list", "list_reply", "opt_ae21", "Sales"],
  ["date_picker", "date_reply", "opt_a54e", "Thursday - 07/01/2027"],
  ["csat", "csat_reply", "opt_114a", "Good"],
] as const;

describe("choosing", () => {
  it.each(PROMPTS)("%s: one answer, with the IDs that were offered", async (name, reply, optionId, title) => {
    const id = await ask(name);
    expect(choice(id)).toEqual({ state: "open", selectedOptionId: null, canChoose: true, notice: null });
    const key = actions.choose(id, optionId);
    expect(choice(id)).toEqual({ state: "sending", selectedOptionId: optionId, canChoose: false, notice: null });
    // The answer has its title from the first moment
    expect(
      choiceTitle(
        me.state,
        me.state.items.find((item) => item.key === key)!,
      ),
    ).toBe(title);
    // An impatient Visitor
    expect(actions.choose(id, optionId)).toBeNull();
    await world.advance(1000);
    expect(choice(id)).toEqual({ state: "answered", selectedOptionId: optionId, canChoose: false, notice: null });
    expect(posted()).toEqual([
      { type: "interactive", reply_to: id, interactive: { type: reply, [reply]: { id: optionId } } },
    ]);
    expect(actions.choose(id, optionId)).toBeNull();
    expect(answers()).toHaveLength(1);
    expect(
      choiceTitle(
        me.state,
        me.state.items.find((item) => item.key === key)!,
      ),
    ).toBe(title);
  });

  it("only what was offered, and only in a prompt", async () => {
    const id = await ask("buttons");
    const text = await ask("text");
    expect(actions.choose(id, "opt_ae21")).toBeNull();
    expect(actions.choose(text, "opt_72ad")).toBeNull();
    expect(actions.choose("msg_none", "opt_72ad")).toBeNull();
    expect(choice(text)).toBeNull();
    await world.advance(1000);
    expect(posted()).toEqual([]);
  });

  it("a prompt that the business closed cannot be answered", async () => {
    const { id } = world.api.say(lead, without(messages.list_closed, "id", "sender", "created_at"));
    await world.advance(100);
    expect(choice(id)).toEqual({ state: "closed", selectedOptionId: null, canChoose: false, notice: null });
    expect(actions.choose(id, "opt_ae21")).toBeNull();
  });

  it("typing the title of a button is a text, and leaves the prompt alone", async () => {
    const id = await ask("buttons");
    me.chat.send("Pro");
    await world.advance(1000);
    expect(posted()).toEqual([{ type: "text", text: { body: "Pro" } }]);
    expect(choice(id)).toMatchObject({ state: "open" });
  });
});

describe("two tabs answer the same prompt", () => {
  it("the first answer wins in both, and the other one is told", async () => {
    const other = world.tab();
    const theirs = createActions(other.chat);
    other.chat.open();
    await world.advance(1000);
    const id = await ask("buttons");
    theirs.choose(id, "opt_89ca");
    actions.choose(id, "opt_72ad");
    await world.advance(2000);
    expect(answers()).toHaveLength(1);
    const winner = { state: "answered", selectedOptionId: "opt_89ca", canChoose: false };
    expect(theirs.choice(itemOf(id, other))).toEqual({ ...winner, notice: null });
    expect(choice(id)).toEqual({ ...winner, notice: "stale" });
    // The losing answer is not left behind as a failed message
    expect(me.state.items.filter(({ status }) => status === "failed")).toEqual([]);
  });
});

describe("a stale prompt", () => {
  it("closes with a notice, also before the API says so in the history", async () => {
    const id = await ask("buttons");
    world.api.refuseNext("POST /messages", "STALE_INTERACTION");
    actions.choose(id, "opt_72ad");
    const heard: number[] = [];
    actions.subscribe(() => heard.push(world.clock.time));
    await world.advance(1000);
    expect(choice(id)).toEqual({ state: "closed", selectedOptionId: null, canChoose: false, notice: "stale" });
    expect(heard.length).toBeGreaterThan(0);
    expect(me.state.items.some(({ status }) => status === "failed")).toBe(false);
    expect(actions.choose(id, "opt_89ca")).toBeNull();
    // Text goes on
    me.chat.send("Something else");
    await world.advance(1000);
    expect(me.texts).toContain("Something else");
  });
});

describe("an answer that did not get through", () => {
  const fail = async (id: string) => {
    world.lose("response", "POST /messages", 6);
    actions.choose(id, "opt_72ad");
    await world.advance(60_000);
  };

  it("the same choice again repeats the same message", async () => {
    const id = await ask("buttons");
    world.lose("request", "POST /messages", 6);
    actions.choose(id, "opt_72ad");
    await world.advance(60_000);
    expect(choice(id)).toEqual({ state: "failed", selectedOptionId: "opt_72ad", canChoose: true, notice: "failed" });
    actions.choose(id, "opt_72ad");
    await world.advance(1000);
    expect(choice(id)).toMatchObject({ state: "answered", selectedOptionId: "opt_72ad" });
    expect(answers()).toHaveLength(1);
  });

  it("another choice replaces it", async () => {
    const id = await ask("buttons");
    world.lose("request", "POST /messages", 6);
    actions.choose(id, "opt_72ad");
    await world.advance(60_000);
    actions.choose(id, "opt_89ca");
    await world.advance(2000);
    expect(choice(id)).toMatchObject({ state: "answered", selectedOptionId: "opt_89ca" });
    expect(answers()).toHaveLength(1);
    expect(me.state.items.some(({ status }) => status === "failed")).toBe(false);
  });

  it("one that had arrived after all counts", async () => {
    me.goOffline();
    me.goOnline();
    world.socketsWork = false;
    const id = await ask("buttons");
    // Without a socket the prompt comes a few seconds later
    await world.advance(10_000);
    await fail(id);
    expect(world.api.count("POST /messages")).toBeGreaterThan(0);
    await world.advance(10_000);
    expect(choice(id)).toMatchObject({ state: "answered", selectedOptionId: "opt_72ad" });
    expect(answers()).toHaveLength(1);
  });

  it("a refusal for another reason leaves the prompt open", async () => {
    const id = await ask("date_picker");
    world.api.refuseNext("POST /messages", "VALIDATION_FAILED");
    actions.choose(id, "opt_a54e");
    await world.advance(1000);
    expect(choice(id)).toEqual({ state: "open", selectedOptionId: null, canChoose: true, notice: "failed" });
    actions.choose(id, "opt_a54e");
    await world.advance(1000);
    expect(choice(id)).toMatchObject({ state: "answered", notice: null });
  });
});

describe("what the business cannot take now", () => {
  it("without funds a rating still goes, a button does not", async () => {
    const button = await ask("buttons");
    const rating = await ask("csat");
    world.api.business.isAvailable = false;
    me.chat.checkAvailability();
    await world.advance(1000);
    expect(choice(button)).toMatchObject({ state: "open", canChoose: false });
    expect(actions.choose(button, "opt_72ad")).toBeNull();
    expect(choice(rating)).toMatchObject({ state: "open", canChoose: true });
  });
});

describe("reactions", () => {
  const own = (id: string) => actions.reaction(itemOf(id));
  const stored = (id: string) => lead.messages.find((message) => message.id === id)!.reactions ?? [];

  it("sets, replaces and removes by the value that is wanted", async () => {
    const id = await ask("text");
    expect(actions.react(id, "👍")).toBe(true);
    expect(own(id)).toBe("👍");
    await world.advance(1000);
    expect(own(id)).toBe("👍");
    actions.react(id, "🙏");
    await world.advance(1000);
    expect(stored(id)).toEqual([{ sender: "visitor", emoji: "🙏" }]);
    actions.react(id, "🙏");
    expect(own(id)).toBeNull();
    await world.advance(1000);
    expect(stored(id)).toEqual([]);
    expect(posted().map(({ reaction }) => (reaction as { emoji: string }).emoji)).toEqual(["👍", "🙏", ""]);
  });

  it("is no line of its own in the chat", async () => {
    const id = await ask("text");
    actions.react(id, "👍");
    expect(me.state.items).toHaveLength(3);
    expect(visibleItems(me.state)).toHaveLength(2);
    await world.advance(1000);
    expect(visibleItems(me.state)).toHaveLength(2);
  });

  it("only on messages of the business, and only when it is allowed", async () => {
    const mine = me.state.items[0]!.id!;
    expect(actions.canReact(itemOf(mine))).toBe(false);
    expect(actions.react(mine, "👍")).toBe(false);
    const id = await ask("text");
    expect(actions.canReact(itemOf(id))).toBe(true);
    expect(actions.react(id, "")).toBe(false);
    expect(actions.react(id, "x".repeat(17))).toBe(false);
    expect(actions.react("msg_none", "👍")).toBe(false);
    await world.advance(1000);
    expect(posted()).toEqual([]);
  });

  it("a Visitor who changes their mind quickly sends only the last word", async () => {
    const id = await ask("text");
    actions.react(id, "👍");
    for (const emoji of ["🙏", "😀", "😀", "❤️"]) actions.react(id, emoji);
    expect(own(id)).toBe("❤️");
    await world.advance(2000);
    expect(stored(id)).toEqual([{ sender: "visitor", emoji: "❤️" }]);
    expect(own(id)).toBe("❤️");
    expect(posted()).toHaveLength(2);
  });

  it("a repeat after a lost answer does not toggle", async () => {
    const id = await ask("text");
    world.lose("response", "POST /messages", 2);
    actions.react(id, "👍");
    await world.advance(10_000);
    expect(stored(id)).toEqual([{ sender: "visitor", emoji: "👍" }]);
    expect(own(id)).toBe("👍");
  });

  it("keeps the reaction of the business, and follows another tab", async () => {
    const other = world.tab();
    const theirs = createActions(other.chat);
    other.chat.open();
    await world.advance(1000);
    const id = await ask("text");
    actions.react(id, "👍");
    world.api.react(lead, id, "🎉");
    await world.advance(1000);
    expect(itemOf(id).reactions).toEqual({ business: "🎉", visitor: "👍" });
    theirs.react(id, "🙏");
    await world.advance(1000);
    expect(own(id)).toBe("🙏");
    expect(theirs.reaction(itemOf(id, other))).toBe("🙏");
  });

  it("one that is refused goes back to what it was", async () => {
    const id = await ask("text");
    world.api.refuseNext("POST /messages", "VALIDATION_FAILED");
    actions.react(id, "👍");
    await world.advance(1000);
    expect(own(id)).toBeNull();
    expect(me.state.items).toHaveLength(2);
    expect(actions.reactionNotice(itemOf(id))).toBe("failed");
    actions.react(id, "👍");
    expect(actions.reactionNotice(itemOf(id))).toBeNull();
    await world.advance(1000);
    expect(own(id)).toBe("👍");
  });

  describe("one that nobody answered", () => {
    const fail = async (what: "request" | "response" = "request") => {
      const id = await ask("text");
      world.lose(what, "POST /messages", 6);
      actions.react(id, "👍");
      expect(actions.reactionNotice(itemOf(id))).toBeNull();
      await world.advance(60_000);
      return id;
    };

    it("stays in sight with a notice, and the same emoji sends it again", async () => {
      const id = await fail();
      expect([own(id), actions.reactionNotice(itemOf(id))]).toEqual(["👍", "failed"]);
      expect(visibleItems(me.state)).toHaveLength(2);
      expect(actions.react(id, "👍")).toBe(true);
      expect(actions.reactionNotice(itemOf(id))).toBeNull();
      await world.advance(1000);
      expect(stored(id)).toEqual([{ sender: "visitor", emoji: "👍" }]);
      expect([own(id), actions.reactionNotice(itemOf(id))]).toEqual(["👍", null]);
    });

    it("another emoji takes its place", async () => {
      const id = await fail();
      actions.react(id, "🙏");
      expect([own(id), actions.reactionNotice(itemOf(id))]).toEqual(["🙏", null]);
      await world.advance(1000);
      expect(stored(id)).toEqual([{ sender: "visitor", emoji: "🙏" }]);
      expect(me.state.items).toHaveLength(2);
    });

    it("goes by itself when the connection is back", async () => {
      const id = await fail();
      me.goOffline();
      me.goOnline();
      await world.advance(5000);
      expect(stored(id)).toEqual([{ sender: "visitor", emoji: "👍" }]);
      expect([own(id), actions.reactionNotice(itemOf(id))]).toEqual(["👍", null]);
    });

    it("has no notice when it had arrived after all", async () => {
      const id = await fail("response");
      expect([own(id), actions.reactionNotice(itemOf(id))]).toEqual(["👍", null]);
      expect(me.state.items).toHaveLength(2);
    });
  });

  it("a change between the acknowledgement and the event goes at once, and shows no old state", async () => {
    const id = await ask("text");
    world.socketsWork = false;
    world.api.disconnect(lead);
    await world.advance(20_000);
    actions.react(id, "👍");
    await world.advance(50);
    expect(stored(id)).toHaveLength(1);
    expect(itemOf(id).reactions).toEqual({});
    const shown = new Set<string | null>();
    me.chat.subscribe(() => shown.add(own(id)));
    actions.react(id, "👍");
    await world.advance(50);
    expect(stored(id)).toEqual([]);
    await world.advance(20_000);
    expect([...shown]).toEqual([null]);
  });

  it("waits offline, and goes when the connection is back", async () => {
    const id = await ask("text");
    me.goOffline();
    actions.react(id, "👍");
    await world.advance(60_000);
    me.goOnline();
    await world.advance(5000);
    expect(stored(id)).toEqual([{ sender: "visitor", emoji: "👍" }]);
    expect(own(id)).toBe("👍");
  });
});

it("a reset leaves no notice and no reaction for the next conversation", async () => {
  const id = await ask("buttons");
  world.api.refuseNext("POST /messages", "STALE_INTERACTION");
  actions.choose(id, "opt_72ad");
  await world.advance(1000);
  actions.react(id, "👍");
  me.chat.reset();
  me.chat.send("A new chat");
  await world.advance(5000);
  expect(world.api.leads[1]!.messages).toHaveLength(1);
  expect(me.texts).toEqual(["A new chat"]);
});

it("nothing is heard after destroy", async () => {
  const id = await ask("buttons");
  const heard: string[] = [];
  actions.subscribe(() => heard.push("changed"));
  actions.destroy();
  world.api.refuseNext("POST /messages", "STALE_INTERACTION");
  actions.choose(id, "opt_72ad");
  await world.advance(1000);
  expect(heard).toEqual([]);
});

it("the Visitor can submit a rating queued behind a refused text", async () => {
  const id = await ask("csat");
  world.api.refuseNext("POST /messages", "CHAT_UNAVAILABLE");
  me.chat.send("Hello again");
  expect(actions.choose(id, "opt_114a")).not.toBeNull();
  await world.advance(500);
  expect(itemOf(id).content).toMatchObject({ state: "answered", selectedOptionId: "opt_114a" });
});
