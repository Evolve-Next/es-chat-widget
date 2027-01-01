// @vitest-environment node
import { describe, expect, it } from "vitest";

import { readChange, readConversation, readFrame } from "../../../../src/webchat/contract/visitor";
import type { Change, Message } from "../../../../src/webchat/conversation/message";
import { Stream } from "../../../../src/webchat/conversation/stream";
import { examples } from "../../../webchat/fake-api";

const message = (id: string): Message => ({
  id,
  clientMessageId: null,
  sender: "business",
  createdAt: "2026-12-29T10:30:00Z",
  replyTo: null,
  content: { type: "text", text: id },
  reactions: {},
});
const created = (sequence: number): Change => ({
  eventId: `e${sequence}`,
  sequence,
  what: { kind: "created", message: message(`m${sequence}`), closedPrompts: [] },
});
const nobody = { delivered: null, read: null };

describe("more new messages than fit on the page that was loaded", () => {
  /** Messages 3 and 4 are on the page, `last` was the last one when the chat asked where it is. */
  const start = (last: string | null, sequence = 0) => {
    const stream = new Stream();
    stream.begin({
      canSend: true,
      canUpload: false,
      unreadCount: 0,
      lastMessageId: last,
      eventCursor: "c0",
      eventSequence: sequence,
      receipts: { business: nobody, visitor: nobody },
    });
    stream.load({ messages: [message("m3"), message("m4")], older: "older" });
    return stream;
  };
  const shown = (stream: Stream) => stream.messages.map(({ id }) => id);

  it("updates the author on overlapping pages and events without repeating a message", () => {
    const stream = start("m3", 2);
    stream.addOlder({ messages: [{ ...message("m3"), senderName: "Rae" }], older: null });
    expect(stream.messages[0]?.senderName).toBe("Rae");
    stream.receive(created(3));
    expect(stream.messages[0]?.senderName).toBeUndefined();
    expect(shown(stream)).toEqual(["m3", "m4"]);
  });

  it("the ones from before the page appear in their place", () => {
    const stream = start("m0");
    stream.receivePage({ changes: [created(1), created(2)], after: "c2", hasMore: true });
    expect(shown(stream)).toEqual(["m3", "m4"]);
    stream.receivePage({ changes: [created(3), created(4), created(5)], after: "c5", hasMore: false });
    expect(shown(stream)).toEqual(["m1", "m2", "m3", "m4", "m5"]);
  });

  it("an older page that comes meanwhile shows none of them twice", () => {
    const stream = start("m0");
    stream.receivePage({ changes: [created(1), created(2)], after: "c2", hasMore: true });
    stream.addOlder({ messages: [message("m0"), message("m1"), message("m2")], older: null });
    stream.receivePage({ changes: [created(3)], after: "c3", hasMore: true });
    expect(shown(stream)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
  });

  it("a reaction to one that waits, and the answer to a question that waits, are there when it appears", () => {
    const stream = start("m0");
    const question: Message = {
      ...message("m1"),
      content: {
        type: "prompt",
        header: null,
        body: "Which one?",
        footer: null,
        question: { kind: "button", options: [{ id: "a", title: "A" }] },
        state: "open",
        selectedOptionId: null,
      } as Message["content"],
    };
    const answer: Message = {
      ...message("m2"),
      sender: "visitor",
      replyTo: "m1",
      content: { type: "reply", optionId: "a", title: "A" } as Message["content"],
    };
    const changes: Change[] = [
      { eventId: "e1", sequence: 1, what: { kind: "created", message: question, closedPrompts: [] } },
      { eventId: "e2", sequence: 2, what: { kind: "reaction", messageId: "m1", sender: "visitor", emoji: "👍" } },
      { eventId: "e3", sequence: 3, what: { kind: "created", message: answer, closedPrompts: ["m1"] } },
      { ...created(3), eventId: "e4", sequence: 4 },
    ];
    stream.receivePage({ changes, after: "c4", hasMore: false });
    expect(shown(stream)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(stream.messages[0]).toMatchObject({
      reactions: { visitor: "👍" },
      content: { state: "answered", selectedOptionId: "a" },
    });
  });

  it.each(["a message that the history does not show", null])("none stays hidden when the last one was %s", (last) => {
    const stream = start(last, 4);
    stream.receivePage({ changes: [created(5)], after: "c5", hasMore: false });
    stream.receive(created(6));
    expect(shown(stream)).toEqual(["m3", "m4", "m5", "m6"]);
  });
});

it("a number that cannot be counted up from is no place in the stream", () => {
  const event = { event_id: "e", event: "message.created", data: {} };
  expect(readChange({ ...event, sequence: 7 })?.sequence).toBe(7);
  for (const sequence of [2 ** 53, 1.5, -1, Infinity, "7", null]) expect(readChange({ ...event, sequence })).toBeNull();
  expect(readFrame({ event: "conversation.ready", data: { sequence: 2 ** 53 } })).toEqual({
    kind: "ready",
    sequence: 0,
  });
  const { payload } = Object.values(examples<{ payload: object }>("conversation"))[0]!;
  expect(readConversation(payload)).not.toBeNull();
  expect(readConversation({ ...payload, event_sequence: 2 ** 53 })).toBeNull();
});
