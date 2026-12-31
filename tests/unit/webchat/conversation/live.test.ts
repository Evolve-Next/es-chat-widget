// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createConversation } from "../../../../src/webchat/conversation";
import type { Ports } from "../../../../src/webchat/conversation/ports";
import type { ApiAnswer, ApiRequest } from "../../../webchat/fake-api";
import { examples, FakeApi, without } from "../../../webchat/fake-api";
import type { Tab } from "../../../webchat/world";
import { FakeClock, KEY, ORIGIN, World } from "../../../webchat/world";

type Json = Record<string, unknown>;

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
const sent = (tab: Tab, event: string) => tab.frames.filter((frame) => frame.event === event);
/** Requests for the order of the conversation, without the ones for availability. */
const reads = (from = 0) =>
  world.api.requests
    .slice(from)
    .filter(({ method, path }) => method === "GET" && !path.endsWith("/availability"))
    .map(({ path }) => path.split("?")[0]!.split("/").at(-1));

describe("pinned recovery scenarios", () => {
  interface Scenario {
    start: { checkpoint: string | null; sequence: number | null; messages: string[] };
    steps: ({ request: string; response: Json } | { socket: Json })[];
    expect: { messages: string[]; checkpoint: string; sequence: number };
  }

  it.each(Object.entries(examples<Scenario>("recovery")))("%s", async (_, scenario) => {
    // The Visitor side is real. The API side is the list of steps, answered one after the other
    const steps = [...scenario.steps];
    const { start } = scenario;
    if (start.checkpoint) {
      const active = examples("conversation").active as { payload: Json };
      const position = { event_cursor: start.checkpoint, event_sequence: start.sequence };
      const messages = start.messages.map((id) => ({
        id,
        type: "text",
        sender: "business",
        text: { body: id },
        created_at: "2026-12-29T10:30:00Z",
      }));
      steps.unshift(
        {
          request: "GET /api/v1/webchat/conversation",
          response: { ...active, payload: { ...active.payload, ...position } },
        },
        {
          request: "GET /api/v1/webchat/messages",
          response: {
            status: 200,
            success: true,
            message: "success",
            payload: { messages, pagination: { has_older: false, before: null, after: null } },
          },
        },
        {
          request: `GET /api/v1/webchat/events?after=${start.checkpoint}`,
          response: {
            status: 200,
            success: true,
            message: "success",
            payload: { events: [], pagination: { after: start.checkpoint, has_more: false } },
          },
        },
      );
    }
    let client: { frame(frame: Json): void } | null = null;
    const playSockets = () => {
      while (steps[0] && "socket" in steps[0] && client) client.frame((steps.shift() as { socket: Json }).socket);
    };
    const api = new FakeApi({ now: world.clock.now });
    api.connect = (_auth, _origin, socket) => {
      client = socket;
      return { receive() {}, close() {} };
    };
    let afterwards: string | null = null;
    api.handle = ({ method, path }: ApiRequest): ApiAnswer => {
      if (path.endsWith("/availability")) return { status: 200, body: examples("availability").decision_example! };
      playSockets();
      const step = steps[0];
      if (!step) {
        // Everything is played. What is asked for next shows the checkpoint
        afterwards = path;
        return { status: 503, body: examples("errors").SERVICE_UNAVAILABLE! };
      }
      if (!("request" in step)) throw new Error(`${method} ${path}, but the next step is a frame`);
      expect(`${method} ${path}`).toBe(step.request);
      steps.shift();
      // What comes over the socket behind it, comes behind it
      world.clock.after(15, playSockets);
      return { status: step.response.status as number, body: step.response };
    };
    world.api = api;
    world.storage.set(
      "es-webchat:id:wc_7kP9mX2q",
      JSON.stringify({ id: "c1", secret: "s".repeat(43), accepted: true }),
    );
    const tab = world.tab();
    tab.chat.open();
    await world.advance(1000);
    if (start.checkpoint && steps[0] && "request" in steps[0] && steps[0].request.includes("/events")) {
      // The scenario begins with a request that nothing else causes: the chat was minimised and opened again
      steps.unshift({
        request: "GET /api/v1/webchat/conversation",
        response: examples("conversation").active!,
      });
      tab.chat.minimise();
      tab.chat.open();
    } else playSockets();
    await world.advance(5000);
    expect(steps).toEqual([]);
    expect(tab.state.items.map(({ id }) => id)).toEqual(scenario.expect.messages);

    // The next live event shows the sequence: it fits right behind the last one. The one after the next does not
    const event = (sequence: number) => ({
      event: "message.created",
      event_id: `evt_x${sequence}`,
      sequence,
      occurred_at: "2026-12-29T10:36:00Z",
      data: {
        id: `msg_x${sequence}`,
        type: "text",
        sender: "business",
        text: { body: "x" },
        created_at: "2026-12-29T10:36:00Z",
      },
    });
    client!.frame(event(scenario.expect.sequence + 1));
    await world.advance(100);
    expect(tab.state.items.at(-1)!.id).toBe(`msg_x${scenario.expect.sequence + 1}`);
    expect(afterwards).toBeNull();
    client!.frame(event(scenario.expect.sequence + 3));
    await world.advance(100);
    expect(tab.state.items.at(-1)!.id).toBe(`msg_x${scenario.expect.sequence + 1}`);
    expect(afterwards).toBe(`/api/v1/webchat/events?after=${scenario.expect.checkpoint}`);
  });
});

describe("the connection", () => {
  it("is there while the chat is open: closed when minimised, back when opened", async () => {
    const tab = await talking();
    expect(tab.socketsOpen).toBe(1);
    expect(tab.state.connection).toBe("live");
    tab.chat.minimise();
    expect(tab.state.connection).toBeNull();
    // Time for the last words
    await world.advance(200);
    expect(tab.socketsOpen).toBe(1);
    await world.advance(50);
    expect(tab.socketsOpen).toBe(0);
    world.api.say(world.api.lead, "While you were away");
    await world.advance(125_000);
    expect(tab.socketsOpened).toBe(1);
    const from = world.api.requests.length;
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "While you were away"]);
    // What is on the screen is continued, not loaded again
    expect(reads(from)).toEqual(["conversation", "events"]);
  });

  it("survives a deployment: buffers what comes after the gap, and fills the gap first", async () => {
    const tab = await talking();
    world.api.disconnect(world.api.lead);
    for (const text of ["a", "b", "c", "d"]) world.api.say(world.api.lead, text);
    await world.advance(1100);
    world.api.say(world.api.lead, "e");
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "a", "b", "c", "d", "e"]);
    expect(world.api.leads).toHaveLength(1);
  });

  it("applies a frame once, however often it comes", async () => {
    const tab = await talking();
    world.api.say(world.api.lead, "once");
    const frame = world.api.lead.events.at(-1)!;
    world.api.signal(world.api.lead, frame);
    world.api.signal(world.api.lead, frame);
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "once"]);
    expect(tab.state.unreadCount).toBe(1);
  });

  it("an event that got lost on the socket is fetched", async () => {
    const tab = await talking();
    const { sockets } = world.api.lead;
    const [client] = sockets;
    sockets.clear();
    world.api.say(world.api.lead, "lost");
    sockets.add(client!);
    world.api.say(world.api.lead, "seen");
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "lost", "seen"]);
  });

  it("an event of a kind that is not known yet keeps its place and changes nothing", async () => {
    const tab = await talking();
    world.api.record(world.api.lead, "message.pinned", { message_id: world.api.lead.messages[0]!.id });
    world.api.say(world.api.lead, "after it");
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "after it"]);
  });

  it("events that are too old: loads the history again and stays in the same Lead", async () => {
    const tab = await talking();
    tab.chat.minimise();
    for (let index = 0; index < 40; index++) world.api.say(world.api.lead, `m${index}`);
    world.api.expireCursors();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(Array.from({ length: 30 }, (_, index) => `m${index + 10}`));
    expect(tab.state.hasOlder).toBe(true);
    tab.chat.send("Still me");
    await world.advance(1000);
    expect(tab.texts.at(-1)).toBe("Still me");
    expect(world.api.leads).toHaveLength(1);
  });

  it("says so after three seconds, and returns after 1, 2, 4, 8, 16 and then every 30 seconds", async () => {
    const tab = await talking();
    world.isUp = false;
    world.api.disconnect(world.api.lead);
    const lostAt = world.clock.time;
    await world.advance(2900);
    expect(tab.state.connection).toBe("connecting");
    await world.advance(200);
    expect(tab.state.connection).toBe("reconnecting");
    const openedAt: number[] = [];
    let known = tab.socketsOpened;
    for (let second = 3; second < 125; second++) {
      await world.advance(1000);
      if (tab.socketsOpened > known) openedAt.push(Math.round((world.clock.time - lostAt) / 1000));
      known = tab.socketsOpened;
    }
    const waits = openedAt.map((at, index) => at - (openedAt[index - 1] ?? 3));
    expect(waits.map((wait) => (wait > 20 ? 30 : wait))).toEqual([4, 8, 16, 30, 30, 30]);
    world.isUp = true;
    await world.advance(31_000);
    expect(tab.state.connection).toBe("live");
  });

  it("does not try offline, and returns at once when online", async () => {
    const tab = await talking();
    tab.goOffline();
    await world.advance(600_000);
    expect(tab.socketsOpened).toBe(1);
    world.api.say(world.api.lead, "Meanwhile");
    tab.goOnline();
    await world.advance(200);
    expect(tab.state.connection).toBe("live");
    expect(tab.texts).toEqual(["Hello", "Meanwhile"]);
  });

  it.each(Object.keys(examples("socket.connect_errors")))("refused with %s", async (code) => {
    const tab = await talking();
    const connect = world.api.connect.bind(world.api);
    let refusals = 0;
    world.api.connect = (...parameters) => {
      if (code === "SERVICE_UNAVAILABLE" && refusals === 1) return connect(...parameters);
      refusals++;
      return examples("socket.connect_errors")[code]!;
    };
    world.api.disconnect(world.api.lead);
    await world.advance(4900);
    expect(refusals).toBe(1);
    await world.advance(120_000);
    const expected = {
      INVALID_CREDENTIAL: "welcome",
      CONVERSATION_EXPIRED: "welcome",
      CONVERSATION_REVOKED: "welcome",
      ORIGIN_NOT_ALLOWED: "hidden",
      CHANNEL_DISABLED: "hidden",
      WIDGET_UPDATE_REQUIRED: "outdated",
      SERVICE_UNAVAILABLE: "active",
    }[code];
    expect(tab.state.phase).toBe(expected);
    expect(refusals).toBe(1);
    expect(tab.socketsOpened).toBe(code === "SERVICE_UNAVAILABLE" ? 3 : 2);
  });

  it("a connection on which the API says nothing counts as lost", async () => {
    const tab = await talking();
    const connect = world.api.connect.bind(world.api);
    let calls = 0;
    world.api.connect = (auth, origin, client) =>
      calls++ ? connect(auth, origin, client) : { receive() {}, close() {} };
    world.api.disconnect(world.api.lead);
    await world.advance(25_000);
    expect(calls).toBe(2);
    expect(tab.state.connection).toBe("live");
  });
});

describe("without any socket", () => {
  const withoutSocket = async () => {
    world.socketsWork = false;
    return talking();
  };

  it("asks for events every five seconds, and sending works", async () => {
    const tab = await withoutSocket();
    await world.advance(10_000);
    expect(tab.state.connection).toBe("polling");
    world.api.say(world.api.lead, "Over HTTP");
    await world.advance(5100);
    expect(tab.texts).toEqual(["Hello", "Over HTTP"]);
    const asked = world.api.count("GET /events");
    await world.advance(60_000);
    expect(world.api.count("GET /events") - asked).toBeGreaterThanOrEqual(11);
    expect(world.api.count("GET /events") - asked).toBeLessThanOrEqual(12);
    tab.chat.send("Fine");
    await world.advance(6000);
    expect(tab.texts).toEqual(["Hello", "Over HTTP", "Fine"]);
    expect(world.api.lead.messages).toHaveLength(3);
  });

  it("only while somebody looks, and slower when it fails", async () => {
    const tab = await withoutSocket();
    await world.advance(10_000);
    tab.hide();
    await world.advance(6000);
    let asked = world.api.count("GET /events");
    await world.advance(300_000);
    expect(world.api.count("GET /events")).toBe(asked);
    tab.show();
    await world.advance(100);
    expect(world.api.count("GET /events")).toBe(asked + 1);
    tab.chat.minimise();
    asked = world.api.count("GET /events");
    await world.advance(60_000);
    expect(world.api.count("GET /events")).toBe(asked);
    tab.chat.open();
    await world.advance(7000);
    world.api.refuseNext("GET /events", "SERVICE_UNAVAILABLE", 20);
    asked = world.api.count("GET /events");
    await world.advance(120_000);
    expect(world.api.count("GET /events") - asked).toBeLessThanOrEqual(9);
    expect(tab.state.connection).toBe("reconnecting");
  });

  it("claims no reading, and tells what was read when a socket is back", async () => {
    const tab = await withoutSocket();
    const message = world.api.say(world.api.lead, "Read me");
    await world.advance(12_000);
    expect(tab.state.unreadCount).toBe(1);
    tab.chat.markViewed(message.id);
    await world.advance(12_000);
    expect(tab.state.unreadCount).toBe(0);
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: null, read: null });
    tab.chat.typing(true);
    expect(tab.frames).toEqual([]);
    world.socketsWork = true;
    await world.advance(31_000);
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: message.id, read: message.id });
    expect(tab.state.connection).toBe("live");
    const asked = world.api.count("GET /events");
    await world.advance(60_000);
    expect(world.api.count("GET /events")).toBe(asked);
  });

  it("tells it also after a reload", async () => {
    const tab = await withoutSocket();
    const message = world.api.say(world.api.lead, "Read me");
    await world.advance(12_000);
    tab.chat.markViewed(message.id);
    tab.reload();
    world.socketsWork = true;
    tab.chat.open();
    await world.advance(1000);
    expect(tab.state.unreadCount).toBe(0);
    expect(world.api.lead.receipts.visitor.read).toBe(message.id);
  });

  it("sends a message once while the way to the API changes", async () => {
    const tab = await withoutSocket();
    for (let round = 0; round < 6; round++) {
      world.socketsWork = round % 2 === 0;
      if (round % 2) world.api.disconnect(world.api.lead);
      world.lose("response", "POST /messages");
      tab.chat.send(`round ${round}`);
      await world.advance(4000);
    }
    await world.advance(40_000);
    expect(tab.texts).toEqual(["Hello", ...Array.from({ length: 6 }, (_, round) => `round ${round}`)]);
    expect(world.api.lead.messages).toHaveLength(7);
  });
});

describe("receipts", () => {
  it("the Visitor's messages go from sent to delivered to read, and never back", async () => {
    const tab = await talking();
    tab.chat.send("Second");
    await world.advance(1000);
    const [first, second] = world.api.lead.messages;
    const statuses = () => tab.state.items.map(({ status }) => status);
    expect(statuses()).toEqual(["sent", "sent"]);
    world.api.receipt(world.api.lead, "delivered", second!.id);
    world.api.receipt(world.api.lead, "read", first!.id);
    await world.advance(100);
    expect(statuses()).toEqual(["read", "delivered"]);
    world.api.record(world.api.lead, "message.read", {
      side: "business",
      through_message_id: first!.id,
      read_at: "2026-12-29T10:35:04Z",
    });
    world.api.receipt(world.api.lead, "read", second!.id);
    world.api.record(world.api.lead, "message.delivered", {
      side: "business",
      through_message_id: first!.id,
      delivered_at: "2026-12-29T10:35:04Z",
    });
    await world.advance(100);
    expect(statuses()).toEqual(["read", "read"]);
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(statuses()).toEqual(["read", "read"]);
  });

  it("delivered when it arrives, read only when it is in view", async () => {
    const tab = await talking();
    const messages = ["one", "two", "three"].map((text) => world.api.say(world.api.lead, text));
    await world.advance(1000);
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: messages[2]!.id, read: null });
    expect(tab.state.unreadCount).toBe(3);
    tab.chat.markViewed(messages[1]!.id);
    await world.advance(100);
    expect(world.api.lead.receipts.visitor.read).toBe(messages[1]!.id);
    expect(tab.state.unreadCount).toBe(1);

    tab.hide();
    tab.chat.markViewed(messages[2]!.id);
    tab.chat.minimise();
    tab.chat.markViewed(messages[2]!.id);
    await world.advance(1000);
    expect(world.api.lead.receipts.visitor.read).toBe(messages[1]!.id);
    expect(sent(tab, "message.read")).toHaveLength(1);
  });

  it("are not repeated", async () => {
    const tab = await talking();
    const message = world.api.say(world.api.lead, "one");
    await world.advance(100);
    tab.chat.markViewed(message.id);
    tab.chat.markViewed(message.id);
    await world.advance(100);
    world.api.disconnect(world.api.lead);
    await world.advance(10_000);
    expect(tab.state.connection).toBe("live");
    expect(sent(tab, "message.read")).toHaveLength(1);
    expect(sent(tab, "message.delivered")).toHaveLength(1);
  });
});

describe("presence", () => {
  it("GET /events says that somebody looks: a hidden chat does not ask, and catches up when it is seen", async () => {
    const tab = await talking();
    world.socketsWork = false;
    world.api.disconnect(world.api.lead);
    await world.advance(20_000);
    tab.hide();
    await world.advance(5000);
    const asked = world.api.count("GET /events");
    world.api.say(world.api.lead, "While away");
    await world.advance(120_000);
    expect(world.api.count("GET /events")).toBe(asked);
    tab.show();
    await world.advance(100);
    expect(world.api.count("GET /events")).toBe(asked + 1);
    expect(tab.texts).toEqual(["Hello", "While away"]);
  });

  it("a chat that opens in a hidden page, or misses an event there, does not ask either", async () => {
    const tab = await talking();
    tab.reload();
    tab.hide();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello"]);
    const asked = world.api.count("GET /events");
    const { lead } = world.api;
    world.api.say(lead, "Next");
    await world.advance(100);
    expect(tab.texts).toEqual(["Hello", "Next"]);
    // One event is lost on the way
    const { signal } = world.api;
    world.api.signal = () => {};
    world.api.say(lead, "Lost");
    world.api.signal = signal;
    world.api.say(lead, "Later");
    await world.advance(60_000);
    expect(world.api.count("GET /events")).toBe(asked);
    tab.show();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello", "Next", "Lost", "Later"]);
  });

  it("looking away and back does not ask for the unread count each time", async () => {
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(40_000);
    const asked = world.api.count("GET /unread");
    for (let index = 0; index < 10; index++) {
      tab.hide();
      tab.show();
      await world.advance(100);
    }
    expect(world.api.count("GET /unread") - asked).toBeLessThanOrEqual(1);
  });

  it("open and visible: a heartbeat every 30 seconds", async () => {
    const tab = await talking();
    await world.advance(119_000);
    expect(world.api.lead.heartbeats).toHaveLength(4);
    expect(world.api.lead.heartbeats[0]).toMatchObject({ chat_open: true, visible: true });
    tab.hide();
    await world.advance(300_000);
    expect(world.api.lead.heartbeats).toHaveLength(4);
    tab.show();
    await world.advance(100);
    expect(world.api.lead.heartbeats).toHaveLength(5);
    expect(JSON.stringify(tab.frames)).not.toContain("http");
  });

  it("minimised and visible: the unread count every 30 seconds, and at once when seen again", async () => {
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(1000);
    expect(world.api.count("GET /unread")).toBe(1);
    world.api.say(world.api.lead, "one");
    await world.advance(30_000);
    expect(tab.state.unreadCount).toBe(1);
    expect(tab.alerts).toBe(1);
    expect(world.api.count("GET /unread")).toBe(2);
    tab.hide();
    world.api.say(world.api.lead, "two");
    await world.advance(300_000);
    expect(world.api.count("GET /unread")).toBe(2);
    tab.show();
    await world.advance(100);
    expect(tab.state.unreadCount).toBe(2);
    expect(world.api.count("GET /unread")).toBe(3);
    expect(world.api.lead.receipts.visitor).toEqual({ delivered: null, read: null });
    await world.advance(29_000);
    expect(world.api.count("GET /unread")).toBe(3);
  });

  it("the number is there right after a reload, before anybody opens the chat", async () => {
    const tab = await talking();
    tab.chat.minimise();
    await world.advance(1000);
    world.api.say(world.api.lead, "one");
    await world.advance(31_000);
    tab.reload();
    expect(tab.state).toMatchObject({ unreadCount: 1 });
    world.api.say(world.api.lead, "two");
    await world.advance(31_000);
    expect(tab.state).toMatchObject({ unreadCount: 2 });
    expect(world.api.count("GET /conversation")).toBe(1);
  });

  it("minimised, an ended conversation is noticed too", async () => {
    const tab = await talking();
    tab.chat.minimise();
    world.api.lead.over = "CONVERSATION_EXPIRED";
    await world.advance(31_000);
    expect(tab.state).toMatchObject({ phase: "welcome", unreadCount: 0 });
    const asked = world.api.requests.length;
    await world.advance(300_000);
    expect(world.api.requests).toHaveLength(asked);
  });

  it("an open chat that nobody looks at draws attention, a visible one does not", async () => {
    const tab = await talking();
    world.api.say(world.api.lead, "seen");
    await world.advance(100);
    expect(tab.alerts).toBe(0);
    tab.hide();
    world.api.say(world.api.lead, "unseen");
    await world.advance(100);
    expect(tab.alerts).toBe(1);
  });
});

describe("typing", () => {
  it("of the Visitor: starts on input, again every 3 seconds, stops after 5 idle seconds", async () => {
    const tab = await talking();
    for (let index = 0; index < 14; index++) {
      tab.chat.typing(true);
      await world.advance(500);
    }
    expect(sent(tab, "typing.changed").map(({ data }) => (data as { typing: boolean }).typing)).toEqual([
      true,
      true,
      true,
    ]);
    await world.advance(4600);
    const frames = sent(tab, "typing.changed");
    expect(frames).toHaveLength(4);
    expect(frames[3]).toMatchObject({ data: { typing: false } });
    await world.advance(60_000);
    expect(sent(tab, "typing.changed")).toHaveLength(4);
  });

  it.each([
    ["sending", (tab: Tab) => void tab.chat.send("Done")],
    ["emptying the field", (tab: Tab) => tab.chat.typing(false)],
    ["minimising", (tab: Tab) => tab.chat.minimise()],
    ["leaving the page", (tab: Tab) => tab.hide()],
  ])("of the Visitor: stops on %s", async (_, act) => {
    const tab = await talking();
    tab.chat.typing(true);
    act(tab);
    await world.advance(20_000);
    expect(sent(tab, "typing.changed").map(({ data }) => (data as { typing: boolean }).typing)).toEqual([true, false]);
  });

  it("of the business: shown until it stops, a message comes, or 8 seconds pass", async () => {
    const tab = await talking();
    const type = async (typing: boolean) => {
      world.api.signal(world.api.lead, { event: "typing.changed", data: { typing } });
      await world.advance(100);
    };
    await type(true);
    expect(tab.state.businessTyping).toBe(true);
    await type(false);
    expect(tab.state.businessTyping).toBe(false);
    await type(true);
    world.api.say(world.api.lead, "There");
    await world.advance(100);
    expect(tab.state.businessTyping).toBe(false);
    await type(true);
    await world.advance(7800);
    expect(tab.state.businessTyping).toBe(true);
    await world.advance(200);
    expect(tab.state.businessTyping).toBe(false);
  });
});

describe("availability", () => {
  it("is asked for on open, and every minute while there is none and somebody looks", async () => {
    world.api.business.isBelowDailyCap = false;
    const tab = world.tab();
    tab.chat.open();
    expect(tab.state.isAvailable).toBe(true);
    await world.advance(1000);
    expect(tab.state.isAvailable).toBe(false);
    await world.advance(120_000);
    expect(world.api.count("GET /availability")).toBe(3);
    tab.hide();
    await world.advance(300_000);
    expect(world.api.count("GET /availability")).toBe(3);
    tab.show();
    await world.advance(100);
    expect(world.api.count("GET /availability")).toBe(4);
    world.api.business.isBelowDailyCap = true;
    tab.chat.checkAvailability();
    await world.advance(100);
    expect(tab.state.isAvailable).toBe(true);
    await world.advance(300_000);
    expect(world.api.count("GET /availability")).toBe(5);
    expect(world.storage.size).toBe(0);
  });

  it("a chat that exists goes on at the daily cap", async () => {
    const tab = await talking();
    world.api.business.isBelowDailyCap = false;
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.state).toMatchObject({ isAvailable: true, capabilities: { canStart: false, canSend: true } });
    tab.chat.reset();
    await world.advance(1000);
    expect(tab.state).toMatchObject({ phase: "welcome", isAvailable: false });
  });

  it("changes over the socket", async () => {
    const tab = await talking();
    const payload = (name: string) => examples<{ payload: Json }>("availability")[name]!.payload;
    world.api.signal(world.api.lead, { event: "availability.changed", data: payload("unfunded_existing_chat") });
    await world.advance(100);
    expect(tab.state).toMatchObject({
      isAvailable: false,
      capabilities: { canSend: false, canReact: true, canSubmitCsat: true },
    });
    world.api.signal(world.api.lead, { event: "availability.changed", data: payload("decision_example") });
    await world.advance(100);
    expect(tab.state).toMatchObject({ isAvailable: true, capabilities: { canUpload: true } });
  });
});

describe("messages of every kind", () => {
  const messages = examples<Json & { id: string }>("messages");

  it("an event that comes again under a new number is not applied twice", async () => {
    const tab = await talking();
    const { lead } = world.api;
    const message = world.api.say(lead, "Nice");
    world.api.react(lead, message.id, "👍");
    const first = structuredClone(lead.events.at(-1)!) as Json;
    world.api.react(lead, message.id, "🙏");
    await world.advance(100);
    world.api.signal(lead, { ...first, sequence: lead.events.length + 1 });
    await world.advance(10);
    expect(tab.state.items.at(-1)!.reactions).toEqual({ business: "🙏" });
  });

  it("pass through, and what is unknown keeps its place", async () => {
    const tab = await talking();
    const kinds = [
      "text",
      "buttons",
      "list",
      "link",
      "date_picker",
      "csat",
      "image",
      "video",
      "audio",
      "document",
      "image_no_longer_available",
      "location",
      "markup_is_text",
      "unknown_type",
      "unknown_interactive_type",
    ];
    for (const kind of kinds) {
      world.api.say(world.api.lead, without(messages[kind]!, "id", "created_at", "sender"));
    }
    await world.advance(1000);
    const contents = tab.state.items.slice(1).map(({ content }) => content);
    expect(contents).toHaveLength(kinds.length);
    expect(contents).toMatchSnapshot();
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.state.items.slice(1).map(({ content }) => content)).toEqual(contents);
  });

  it("a choice answers its prompt in every tab", async () => {
    const tab = await talking();
    const other = world.tab();
    other.chat.open();
    await world.advance(1000);
    const prompt = world.api.say(world.api.lead, {
      type: "interactive",
      interactive: messages.buttons!.interactive,
    });
    await world.advance(100);
    tab.chat.send({
      type: "interactive",
      reply_to: prompt.id,
      interactive: { type: "button_reply", button_reply: { id: "opt_72ad" } },
    });
    await world.advance(100);
    for (const { state } of [tab, other]) {
      expect(state.items.at(-2)!.content).toMatchObject({
        type: "prompt",
        state: "answered",
        selectedOptionId: "opt_72ad",
      });
      expect(state.items.at(-1)).toMatchObject({
        content: { type: "reply", kind: "button_reply", optionId: "opt_72ad", title: "Pro" },
        replyTo: prompt.id,
        status: "sent",
      });
    }
  });

  it.each([
    ["choice_closes_repeated_prompt", { msg_9bb2: "answered", msg_9bb3: "closed" }],
    ["typed_text_closes_prompt", { msg_7ce2: "closed" }],
  ])("%s: closes what the event names", async (name, expected) => {
    const tab = await talking();
    const { lead } = world.api;
    for (const id of Object.keys(expected)) {
      world.api.say(lead, { id, type: "interactive", interactive: messages.buttons!.interactive });
    }
    await world.advance(100);
    const event = structuredClone(examples("socket.server_events")[name]!);
    world.api.signal(lead, { ...event, sequence: lead.events.length + 1 });
    await world.advance(10);
    const states = Object.fromEntries(
      tab.state.items.flatMap(({ id, content }) => (content.type === "prompt" ? [[id, content.state]] : [])),
    );
    expect(states).toEqual(expected);
  });

  it("reactions of both sides come, change and go", async () => {
    const tab = await talking();
    const message = world.api.say(world.api.lead, "Nice");
    await world.advance(100);
    const react = async (emoji: string) => {
      tab.chat.send({ type: "reaction", reaction: { message_id: message.id, emoji } });
      await world.advance(100);
    };
    await react("👍");
    world.api.react(world.api.lead, message.id, "🙏");
    await world.advance(100);
    expect(tab.state.items).toHaveLength(2);
    expect(tab.state.items[1]!.reactions).toEqual({ visitor: "👍", business: "🙏" });
    await react("");
    expect(tab.state.items[1]!.reactions).toEqual({ business: "🙏" });
    expect(tab.state.unreadCount).toBe(1);
  });
});

describe("a connection that breaks", () => {
  it("a lost connection comes back at once with the network, but not before the time that the API asked for", async () => {
    const tab = await talking();
    world.socketsWork = false;
    world.api.disconnect(world.api.lead);
    await world.advance(100_000);
    const opened = tab.socketsOpened;
    world.socketsWork = true;
    tab.goOffline();
    tab.goOnline();
    await world.advance(100);
    expect(tab.socketsOpened).toBe(opened + 1);
    expect(tab.state.connection).toBe("live");

    world.api.refuseNext("GET /events", "SERVICE_UNAVAILABLE_with_retry_after");
    tab.goOffline();
    await world.advance(5000);
    world.socketsWork = false;
    tab.goOnline();
    await world.advance(3000);
    const asked = world.api.count("GET /events");
    tab.goOffline();
    tab.goOnline();
    await world.advance(1000);
    expect(world.api.count("GET /events")).toBe(asked);
  });

  it("a socket attempt without any outcome does not stop live delivery for good (L19, L20)", async () => {
    const clock = new FakeClock();
    const api = new FakeApi({ now: clock.now, keys: [KEY], origins: [ORIGIN] });
    let attempts = 0;
    const ports: Ports = {
      clock,
      random: () => 0,
      randomBytes: (count) => new Uint8Array(count).fill(7),
      storage: null,
      exclusive: null,
      page: {
        state: () => ({ visible: true, online: true }),
        onChange: () => () => {},
        onLeave: () => () => {},
        firstContact: () => ({}),
        current: () => ({}),
      },
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const headers = Object.fromEntries(
          Object.entries(init!.headers as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value]),
        );
        const { status, body } = api.handle({
          method: init!.method!,
          path: url.pathname + url.search,
          headers,
          origin: ORIGIN,
          ...(init!.body ? { body: JSON.parse(init!.body as string) as unknown } : {}),
        });
        return new Response(JSON.stringify(body), { status });
      },
      // What the Socket.IO adapter does when the transport dies before the namespace answers: see live-socket.test.ts
      openSocket: () => (attempts++, { send() {}, close() {} }),
      challenge: async () => "",
    };
    const chat = createConversation({ apiBase: "https://api.easysocial.in", widgetKey: KEY, ports });
    chat.open();
    chat.send("Hello");
    await clock.advance(5000);
    api.say(api.lead, "Can you hear me?");
    await clock.advance(300_000);
    expect({ attempts: attempts > 1, texts: chat.getState().items.length }).toEqual({ attempts: true, texts: 2 });
  });

  it("looking away and back does not cut short the wait that the API asked for (H23)", async () => {
    const tab = await talking();
    world.api.refuseNext("GET /events", "SERVICE_UNAVAILABLE_with_retry_after", 50);
    world.socketsWork = false;
    world.api.disconnect(world.api.lead);
    await world.advance(20_000);
    const before = world.api.count("GET /events");
    const opened = tab.socketsOpened;
    for (let index = 0; index < 10; index++) {
      tab.hide();
      await world.advance(100);
      tab.show();
      await world.advance(100);
    }
    expect({ events: world.api.count("GET /events") - before, sockets: tab.socketsOpened - opened }).toEqual({
      events: expect.toSatisfy((count: number) => count <= 1) as number,
      sockets: expect.toSatisfy((count: number) => count <= 1) as number,
    });
  });

  it("a connection that breaks right after each ready is not opened every second (L19)", async () => {
    const tab = await talking();
    const opened = tab.socketsOpened;
    for (let index = 0; index < 600; index++) {
      if (world.api.lead.sockets.size) world.api.disconnect(world.api.lead);
      await world.advance(500);
    }
    expect(tab.socketsOpened - opened).toBeLessThan(60);
  });
});

it("the Visitor sees a whole burst in order even when it overtakes the first page", async () => {
  const tab = world.tab();
  tab.chat.send("Hello");
  await world.advance(500);
  tab.reload();
  tab.chat.open();
  // GET /conversation has taken its checkpoint, GET /messages has not run yet.
  await world.advance(15);
  const replies = Array.from({ length: 31 }, (_, i) => "Reply " + i);
  for (const text of replies) world.api.say(world.api.lead, text);
  await world.advance(2000);
  expect(world.api.violations).toEqual([]);
  expect(tab.texts).toEqual(replies);
});

it("the Visitor sees the latest reaction when older messages arrive", async () => {
  const tab = world.tab();
  tab.chat.send("Oldest message");
  await world.advance(500);
  const lead = world.api.lead;
  for (let i = 0; i < 30; i++) world.api.say(lead, String(i));
  tab.reload();
  tab.chat.open();
  await world.advance(500);
  expect(tab.state.hasOlder).toBe(true);
  void tab.chat.loadOlder();
  world.latency = () => 500;
  await world.advance(11);
  world.latency = () => 10;
  world.api.react(lead, lead.messages[0]!.id, "👍");
  await world.advance(1000);
  expect(tab.texts[0]).toBe("Oldest message");
  expect(world.api.violations).toEqual([]);
  expect(tab.state.items[0]!.reactions.business).toBe("👍");
});
