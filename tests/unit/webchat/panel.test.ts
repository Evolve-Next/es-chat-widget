import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import limits from "../../../contract/webchat/v1/limits.json";
import { mountPanel } from "../../../src/webchat/app/panel";
import type { WebChatFrame } from "../../../src/webchat/app-interface";
import { readSettings, TEXT_LIMIT } from "../../../src/webchat/contract";
import { wireFixtures } from "../../../src/webchat/contract/fixtures";
import type { Conversation, ConversationState } from "../../../src/webchat/conversation";
import type { Content } from "../../../src/webchat/conversation/message";
import { sampleConversation, sampleItem } from "../../../src/webchat/dev/sample-conversation";
import { ALL_FEATURES, sampleMedia } from "../../../src/webchat/dev/sample-media";
import type { WebChatSettings } from "../../../src/webchat/settings";
import { World } from "../../webchat/world";

const mounted: (() => void)[] = [];
const setup = <C extends Conversation>(conversation: C, wire: unknown = wireFixtures.default, later = {}) => {
  const element = document.createElement("div");
  document.body.append(element);
  const container = document.createElement("div");
  element.attachShadow({ mode: "open" }).append(container);
  const frame = {
    container,
    addStyles: () => {},
    settings: wire,
    requestClose: vi.fn(),
    setUnread: vi.fn(),
    remove: vi.fn(),
    ...later,
  } satisfies WebChatFrame;
  let isMuted = false;
  const sound = {
    allow: vi.fn(),
    play: vi.fn(),
    isMuted: () => isMuted,
    setMuted: vi.fn((muted: boolean) => (isMuted = muted)),
  };
  const panel = mountPanel(frame, readSettings(wire) as WebChatSettings, conversation, sound, {
    media: sampleMedia(),
    features: ALL_FEATURES,
  });
  mounted.push(() => panel.unmount?.());
  panel.open(true);
  const find = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector);
  const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
  const type = (text: string) => {
    const field = find<HTMLTextAreaElement>("textarea")!;
    field.value = text;
    field.dispatchEvent(new Event("input"));
    return field;
  };
  const submit = () => find("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  const button = (text: string) => all("button").find((each) => each.textContent === text && !each.closest("[hidden]"));
  const said = () => all("[aria-live=polite] p").map((line) => line.textContent);
  return { host: element, container, find, all, type, submit, button, said, frame, sound, panel, conversation };
};

/** The panel on the real engine, with the API in memory. */
const live = (wire?: unknown) => {
  const world = new World();
  const tab = world.tab();
  return { ...setup(tab.chat, wire), world, tab };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const show = async (state: Partial<ConversationState>, wire?: unknown) => {
  const parts = setup(sampleConversation(state), wire);
  await settle();
  return parts;
};

beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => {
  for (const stop of mounted.splice(0)) stop();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("mountPanel", () => {
  it("shows business text as text", () => {
    const { container, find } = setup(sampleConversation(), wireFixtures["html-in-text"]);
    expect(find("#name")!.textContent).toBe("<b>Bold & Co</b>");
    expect(find(".starter")!.textContent).toBe("<i>View</i> pricing");
    expect(container.querySelector("b, i, script, img, .bubble a")).toBeNull();
  });

  it("leaves out what the business has not set", () => {
    const { find } = setup(sampleConversation(), wireFixtures.white_label_without_brand);
    expect(find(".attribution")).toBeNull();
    expect(find(".privacy")).toBeNull();
    expect(find(".menu")).toBeNull();
    expect(find(".starters")!.hidden).toBe(true);
  });

  it("names the platform or the partner, exactly as the API says", () => {
    expect(setup(sampleConversation()).find(".attribution")!.textContent).toBe("Powered by EasySocial");
    document.body.innerHTML = "";
    const partner = setup(sampleConversation(), wireFixtures.white_label);
    expect(partner.find(".attribution")!.textContent).toBe("Powered by MsgMaker");
  });
});

describe("sending", () => {
  it("sends a starter's label as text, hides starters while sending and once accepted", async () => {
    const { find, world, tab } = live();
    find(".starter")!.click();
    // A second tap would be a second message
    await settle();
    find(".starter")!.click();
    expect(find(".starters")!.hidden).toBe(true);
    await world.advance(1000);
    await settle();
    expect(world.api.lead.messages.map(({ text }) => text)).toEqual([{ body: "View pricing" }]);
    expect(find(".starters")!.hidden).toBe(true);
    expect(find(".unavailable")).toBeNull();

    tab.chat.reset();
    await settle();
    expect(find(".starters")!.hidden).toBe(false);
    expect(find(".message")).toBeNull();
    expect(world.api.violations).toEqual([]);
  });

  it("trims a text, shows it at once and empties the field", async () => {
    const { type, submit, find, world } = live();
    const field = type("  Hello ");
    submit();
    expect(field.value).toBe("");
    await settle();
    expect(find(".message.visitor .bubble")!.textContent).toBe("Hello");
    expect(find(".status")!.textContent).toBe("Sending…");
    await world.advance(1000);
    await settle();
    expect(world.api.lead.messages.map(({ text }) => text)).toEqual([{ body: "Hello" }]);
    expect(find(".status")!.textContent).toBe("Sent");
  });

  it("keeps the draft, hides the starters, and says so, when the business is unavailable", async () => {
    const { find, type, submit, world, said } = live();
    world.api.business.isAvailable = false;
    await world.advance(1000);
    await settle();
    const field = type("Hello");
    submit();
    await settle();
    expect(field.value).toBe("Hello");
    expect(find(".starters")!.hidden).toBe(true);
    const log = find(".unavailable")!;
    expect(log.closest('[role="log"]')).toBeNull();
    expect(find(".composer")!.hidden).toBe(true);
    expect(log.textContent).toContain("We're currently unavailable.");
    expect(log.querySelector("a")!.href).toBe("https://wa.me/919876543210");
    expect(log.textContent).not.toContain("Hello");
    expect(said()).toContain("We're currently unavailable.");
    expect(world.api.leads).toEqual([]);
    world.api.business.isAvailable = true;
    log.querySelector("button")!.click();
    await world.advance(1000);
    await settle();
    expect(find(".starters")!.hidden).toBe(false);
  });

  it("a text that is refused only when it arrives stays, with a way to send it again", async () => {
    const { find, type, submit, button, world } = live();
    await world.advance(1000);
    world.api.business.isAvailable = false;
    type("Hello");
    submit();
    await world.advance(1000);
    await settle();
    expect(find(".unavailable")).not.toBeNull();
    expect(find(".message .failure")!.textContent).toBe("Not sent");
    world.api.business.isAvailable = true;
    find(".unavailable button")!.click();
    await world.advance(1000);
    await settle();
    expect(find(".unavailable")).toBeNull();
    button("Try again")!.click();
    await world.advance(1000);
    await settle();
    expect(find(".message .status")!.textContent).toBe("Sent");
    expect(find(".unavailable")).toBeNull();
    expect(world.api.lead.messages).toHaveLength(1);
  });

  it("has no WhatsApp action when the business has it off", async () => {
    const { find } = await show({ isAvailable: false }, wireFixtures.minimal);
    expect(find(".unavailable")!.hidden).toBe(false);
    expect(find(".unavailable a")).toBeNull();
  });

  it("does not send blank text, and the same text twice only when asked twice", async () => {
    const { type, submit, world } = live();
    type("   ");
    submit();
    submit();
    type("Hello");
    submit();
    submit();
    await world.advance(1000);
    expect(world.api.lead.messages).toHaveLength(1);
    type("Hello");
    submit();
    await world.advance(1000);
    expect(world.api.lead.messages).toHaveLength(2);
  });

  it("counts characters as the contract does, shows them near the limit, and never cuts a text", async () => {
    expect(TEXT_LIMIT).toBe(limits.text);
    const { type, submit, find, world, said } = live();
    type("a".repeat(TEXT_LIMIT - 200));
    expect(find("#counter")!.hidden).toBe(true);
    // Two UTF-16 units each
    const field = type("🙂".repeat(TEXT_LIMIT));
    expect(find("#counter")!.textContent).toBe("4,096 / 4,096");
    expect(field.getAttribute("aria-invalid")).toBe("false");
    type("🙂".repeat(TEXT_LIMIT + 1));
    expect(find("#counter")!.textContent).toBe("4,097 / 4,096 · Your message is 1 character too long.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    submit();
    expect([...field.value]).toHaveLength(TEXT_LIMIT + 1);
    expect(said()).toContain("Your message is 1 character too long.");
    type("🙂".repeat(TEXT_LIMIT));
    submit();
    await world.advance(1000);
    expect(world.api.lead.messages).toHaveLength(1);
    expect(world.api.violations).toEqual([]);
  });
});

describe("messages", () => {
  const media = {
    id: "file",
    mimeType: null,
    filename: null,
    size: null,
    available: true,
    caption: null,
    voice: false,
    durationSeconds: null,
    width: null,
    height: null,
    previewId: null,
  };
  const words = { header: null, body: "Choose a plan", footer: null };
  const types: [string, Content, string][] = [
    [
      "a photo",
      { type: "image", media: { ...media, previewId: "small", caption: "Front view" } },
      "Loading…Front view",
    ],
    [
      "a removed file",
      { type: "video", media: { ...media, available: false } },
      "This attachment is no longer available",
    ],
    ["a voice note", { type: "audio", media: { ...media, voice: true } }, "Voice message"],
    ["a document", { type: "document", media: { ...media, filename: "brief.pdf" } }, "Document: brief.pdfPDF"],
    [
      "a location",
      { type: "location", latitude: 1, longitude: 2, name: "India Gate", address: null },
      "Location: India Gate1, 2Open in Maps (opens in a new tab)",
    ],
    [
      "a question",
      {
        type: "prompt",
        question: { kind: "csat", options: [{ id: "a", title: "Good" }] },
        state: "open",
        selectedOptionId: null,
        ...words,
      },
      "Choose a plan",
    ],
    ["an answer", { type: "reply", kind: "list_reply", optionId: "a", title: "Sales" }, "Sales"],
    ["an unknown type", { type: "unknown" }, "This message cannot be displayed. Please refresh the chat."],
  ];
  it.each(types)("shows %s in a readable form", async (_, content, text) => {
    const { find } = await show({ phase: "active", items: [sampleItem("business", content)] });
    expect(find(".message .bubble")!.textContent).toBe(text);
  });

  it("keeps the order while messages come at both ends, in between, move and go", { timeout: 20_000 }, async () => {
    const all = Array.from({ length: 260 }, (_, index) => sampleItem("business", `Message ${index}`));
    const { conversation, find, all: every } = await show({ phase: "active", items: all.slice(200, 230) });
    const element = find(".message")!;
    const shows = async (items: typeof all) => {
      conversation.set({ items });
      await settle();
      const texts = every(".message .bubble").map(({ textContent }) => textContent);
      expect(texts).toEqual(items.map(({ content }) => (content.type === "text" ? content.text : "")));
      // No group is empty, and none grows without end
      const sizes = every(".group").map(({ childElementCount }) => childElementCount);
      expect(Math.min(...sizes, 1)).toBe(1);
      expect(Math.max(...sizes, 1)).toBeLessThanOrEqual(100);
    };
    for (let from = 170; from >= 20; from -= 30) await shows(all.slice(from, 230));
    for (let to = 231; to <= 260; to++) await shows(all.slice(20, to));
    await shows([...all.slice(20, 100), all[0]!, ...all.slice(100, 260)]);
    await shows([...all.slice(20, 258), all[259]!, all[258]!]);
    await shows([...all.slice(20, 60), ...all.slice(180, 260)]);
    expect(element.isConnected).toBe(true);
    await shows([]);
    expect(find(".messages")!.childElementCount).toBe(0);
    await shows(all.slice(0, 3));
  });

  it("opens a link button only at a safe address", async () => {
    const button = (url: string) => sampleItem("business", { type: "link", label: "Go", url, ...words });
    const { all } = await show({
      phase: "active",
      items: [button("https://example.com/plans"), button("javascript:alert(1)")],
    });
    expect(all(".message a").map((link) => link.getAttribute("href"))).toEqual(["https://example.com/plans"]);
  });

  it("shows HTML in a message as text", async () => {
    const { container, find } = await show({
      phase: "active",
      items: [sampleItem("business", `<img src=x onerror="alert(1)"> javascript:alert(2)`)],
    });
    expect(find(".message .bubble")!.textContent).toBe(`<img src=x onerror="alert(1)"> javascript:alert(2)`);
    expect(container.querySelector(".message img, .message a")).toBeNull();
  });

  it("keeps the element of a message while its status changes", async () => {
    const item = sampleItem("visitor", "Hello", { status: "sending" });
    const { find, conversation, all } = await show({ phase: "active", items: [item] });
    const bubble = find(".message .bubble")!;
    const text = bubble.firstChild;
    for (const status of ["sent", "delivered", "read"] as const) {
      conversation.set({ items: [{ ...item, status }, sampleItem("business", status)] });
      await settle();
      expect(find(".status")!.textContent!.toLowerCase()).toBe(status);
    }
    expect(find(".message .bubble")).toBe(bubble);
    expect(bubble.firstChild).toBe(text);
    expect(all(".message")).toHaveLength(2);
  });

  it("counts the 90-character heading limit in Unicode characters, including emoji", async () => {
    const at90 = sampleItem("visitor", "🙂".repeat(90));
    const at91 = sampleItem("visitor", "🙂".repeat(91));
    const { all } = await show({ phase: "active", items: [at90, at91] });
    const [first, second] = all(".message.visitor");
    expect(first!.classList.contains("heading")).toBe(true);
    expect(first!.classList.contains("long")).toBe(false);
    expect(second!.classList.contains("heading")).toBe(true);
    expect(second!.classList.contains("long")).toBe(true);
  });

  it("puts a text that was refused for good back into the field", async () => {
    const failed = sampleItem("visitor", "Hello", { status: "failed", failure: "VALIDATION_FAILED" });
    const { find, button, type } = await show({ items: [failed] });
    expect(button("Try again")).toBeUndefined();
    type("and more");
    button("Edit")!.click();
    await settle();
    expect(find<HTMLTextAreaElement>("textarea")!.value).toBe("Hello\nand more");
    expect(find(".message")).toBeNull();
  });

  it("shows an immediate status on every unsent message: rate-limited, offline and failed", async () => {
    const first = sampleItem("visitor", "First unsent", { status: "sending" });
    const second = sampleItem("visitor", "One too many", { status: "sending" });
    const { all, conversation } = await show({
      phase: "active",
      items: [first, second],
      limitedUntil: Date.now() + 12_000,
    });
    for (const status of all(".message.visitor .status")) {
      expect(status.textContent).toBe("Waiting. It goes out by itself.");
      expect(status.classList.contains("sr-only")).toBe(false);
      expect(status.classList.contains("pending")).toBe(true);
    }
    conversation.set({ limitedUntil: null, isOnline: false });
    await settle();
    for (const status of all(".message.visitor .status")) {
      expect(status.textContent).toBe("Waiting. It goes out by itself.");
      expect(status.classList.contains("sr-only")).toBe(false);
      expect(status.classList.contains("pending")).toBe(true);
    }
  });
});

describe("the last chat has ended", () => {
  const ended = { reason: "revoked" as const, drafts: ["Is it on its way?"] };
  const talk = [sampleItem("visitor", "Hello again"), sampleItem("business", "Welcome back")];

  it("beside a chat that another tab has started: shows both, and sends the text there", async () => {
    const { conversation, find, all, button } = await show({ phase: "active", items: talk, ended });
    expect(all(".message")).toHaveLength(2);
    expect(find(".ended")!.textContent).toContain("Your message is not sent yet.");
    expect(find(".ended")!.textContent).not.toContain("starts a new chat");
    const confirm = vi.spyOn(conversation, "confirmNewChat");
    button("Send in this chat")!.click();
    await settle();
    expect(confirm).toHaveBeenCalledOnce();
    expect(find(".ended")).toBeNull();
    expect(all(".message")).toHaveLength(2);
  });

  it("beside a running chat with nothing unsent: OK takes the notice away", async () => {
    const { all, find, button } = await show({ phase: "active", items: talk, ended: { ...ended, drafts: [] } });
    expect(all(".ended button").map(({ textContent }) => textContent)).toEqual(["OK"]);
    button("OK")!.click();
    await settle();
    expect(find(".ended")).toBeNull();
  });

  it("beside a running chat with nothing unsent: the next message goes out without a question", async () => {
    const start = { phase: "active" as const, items: talk, ended: { ...ended, drafts: [] } };
    const { all, find, type, submit } = await show(start);
    type("Thanks!");
    submit();
    await settle();
    expect(find(".ended")).toBeNull();
    expect(all(".message .bubble").map(({ textContent }) => textContent)).toContain("Thanks!");
  });

  it("in an outdated version: the text is there to copy, without a button that could do nothing", async () => {
    const { conversation, find, all, said } = await show({ ended });
    conversation.set({ phase: "outdated" });
    await settle();
    expect(find(".outdated .draft")!.textContent).toBe("Is it on its way?");
    expect(find(".outdated")!.textContent).toContain("Copy it before you refresh the page.");
    expect(all(".outdated button")).toEqual([]);
    expect(find(".ended")).toBeNull();
    expect(said().join(" ")).toContain("Copy it before");
    conversation.set({ isOnline: false });
    await settle();
    expect(find(".outdated .draft")).not.toBeNull();
    conversation.set({ isOnline: true, ended: { ...ended, drafts: [] } });
    await settle();
    expect(find(".outdated")!.textContent).not.toContain("Copy it");
  });

  it("the question is read out, with what to do about the text", async () => {
    const { conversation, said } = await show({});
    conversation.set({ ended });
    await settle();
    expect(said()).toEqual([
      "Your previous chat has ended. Your message is not sent yet. Sending it starts a new chat.",
    ]);
  });

  it("nothing is left in the field after a reset, also not a text that is still asked about", async () => {
    const { all, find, button, type, conversation } = await show({ phase: "active", items: talk, ended });
    type("and something else");
    find('[aria-label="Chat menu"]')!.click();
    button("Start new chat")!.click();
    conversation.reset = () => conversation.set({ phase: "welcome", items: [], ended: null, resetCount: 1 });
    all(".confirm .primary")[0]!.click();
    await settle();
    expect(find<HTMLTextAreaElement>("textarea")!.value).toBe("");
  });
});

describe("one status at a time, the most important one", () => {
  const all = {
    isOnline: false,
    ended: { reason: "expired" as const, drafts: [] },
    isAvailable: false,
    limitedUntil: Date.now() + 60_000,
    connection: "reconnecting" as const,
  };
  const over: [string, Partial<ConversationState>][] = [
    ["offline", { isOnline: true }],
    ["ended", { ended: null }],
    ["unavailable", { isAvailable: true }],
    ["limited", { limitedUntil: null }],
    ["reconnecting", { connection: "live" }],
  ];

  it("each shows once those above it are over", async () => {
    const { conversation, find, said } = await show({
      phase: "active",
      items: [sampleItem("visitor", "Hello")],
      ...all,
    });
    const shown = () => {
      const strip = find(".strip")!;
      const hint = find(".hint")!;
      return [
        !strip.hidden && (strip.textContent!.startsWith("You are offline") ? "offline" : "reconnecting"),
        find(".ended") && "ended",
        find(".unavailable") && "unavailable",
        !hint.hidden && "limited",
      ].filter(Boolean);
    };
    for (const [name, isOver] of over) {
      expect(shown()).toEqual([name]);
      conversation.set(isOver);
      await settle();
    }
    expect(shown()).toEqual([]);
    expect(said().at(-1)).toBe("Connected again");
  });

  it("an update that is required comes before the rest, but not before offline", async () => {
    const { conversation, find } = await show({ phase: "outdated", ...all });
    expect(find(".outdated")).toBeNull();
    conversation.set({ isOnline: true });
    await settle();
    expect(find(".outdated")).not.toBeNull();
    expect(find(".ended, .unavailable")).toBeNull();
  });
});

describe("what a screen reader hears", () => {
  const message = (text: string) => sampleItem("business", text);

  it("each new message once, but not the history", async () => {
    const items = [message("Old 1"), message("Old 2"), message("Old 3")];
    const { conversation, said } = await show({ phase: "loading" });
    conversation.set({ phase: "active", items });
    await settle();
    expect(said()).toEqual([]);
    conversation.set({ items: [...items, message("New")] });
    await settle();
    conversation.set({ businessTyping: true });
    await settle();
    expect(said()).toEqual(["Acme Support: New"]);
    conversation.set({ items: [message("Even older"), ...conversation.getState().items] });
    await settle();
    expect(said()).toHaveLength(1);
  });

  it("an answer that is here before the first history: the chat started in front of the Visitor", async () => {
    const { conversation, said } = await show({});
    const hello = sampleItem("visitor", "Hello", { status: "sending" });
    conversation.set({ items: [hello] });
    await settle();
    conversation.set({ phase: "loading", items: [{ ...hello, status: "sent" }] });
    await settle();
    conversation.set({ phase: "active", items: [{ ...hello, status: "sent" }, message("Automatic answer")] });
    await settle();
    expect(said()).toEqual(["Message sent", "Acme Support: Automatic answer"]);
  });

  it("that earlier messages load, and whether they came", async () => {
    const items = [message("New")];
    const { conversation, said, button, find } = await show({ phase: "active", items, hasOlder: true });
    conversation.set({ isLoadingOlder: true });
    await settle();
    conversation.set({ isLoadingOlder: false });
    await settle();
    expect(button("Earlier messages could not be loaded. Try again")).toBeDefined();
    conversation.set({ isLoadingOlder: true });
    await settle();
    conversation.set({ isLoadingOlder: false, hasOlder: false, items: [message("Old"), ...items] });
    await settle();
    expect(find(".older")!.hidden).toBe(true);
    expect(said()).toEqual([
      "Loading earlier messages…",
      "Earlier messages could not be loaded. Try again",
      "Loading earlier messages…",
      "Earlier messages loaded",
    ]);
  });

  it("only the number when many arrive at once", async () => {
    const first = message("Hi");
    const { conversation, said } = await show({ phase: "active", items: [first] });
    conversation.set({ items: [first, message("a"), message("b"), message("c")] });
    await settle();
    expect(said()).toEqual(["3 new messages"]);
  });

  it("that a message was sent, or why it was not", async () => {
    const item = sampleItem("visitor", "Hello", { status: "sending" });
    const { conversation, said } = await show({ phase: "active", items: [item] });
    conversation.set({ items: [{ ...item, status: "sent" }] });
    await settle();
    conversation.set({ items: [{ ...item, status: "read" }] });
    await settle();
    expect(said()).toEqual(["Message sent"]);
    const other = sampleItem("visitor", "Hello", { status: "sending" });
    conversation.set({ items: [other] });
    await settle();
    conversation.set({ items: [{ ...other, status: "failed", failure: "NETWORK", canRetry: true }] });
    await settle();
    expect(said()).toEqual(["Message sent", "Not sent. Please check your connection."]);
  });

  it("when the connection goes and returns", async () => {
    const { conversation, said } = await show({ phase: "active", connection: "live" });
    conversation.set({ isOnline: false });
    await settle();
    conversation.set({ isOnline: true });
    await settle();
    expect(said()).toEqual(["You are offline. Messages go out when you are back.", "Connected again"]);
  });

  it("not that it is connected again while it only tries to", async () => {
    const { conversation, said } = await show({ phase: "active", connection: "reconnecting" });
    conversation.set({ connection: "connecting" });
    await settle();
    expect(said()).toEqual(["Reconnecting…"]);
    conversation.set({ connection: "polling" });
    await settle();
    expect(said()).toEqual(["Reconnecting…", "Connected again"]);
  });
});

describe("what the loader hears", () => {
  it("the unread count, also while the chat is minimised", async () => {
    const { conversation, panel, frame } = await show({ phase: "active" });
    panel.hide();
    conversation.set({ unreadCount: 3 });
    await settle();
    expect(frame.setUnread).toHaveBeenLastCalledWith(3);
  });

  it("that Web chat is not for this page any more", async () => {
    const { conversation, frame } = await show({ phase: "active" });
    conversation.set({ phase: "hidden" });
    await settle();
    expect(frame.remove).toHaveBeenCalledOnce();
  });

  it("nothing new from a loader of the first release: the chat only closes", async () => {
    const conversation = sampleConversation({ phase: "active" });
    const { frame } = setup(conversation, undefined, { setUnread: undefined, remove: undefined });
    conversation.set({ phase: "hidden" });
    await settle();
    expect(frame.requestClose).toHaveBeenCalledOnce();
  });
});

describe("the menu", () => {
  it("offers a new chat and the sound once there is a conversation", async () => {
    const { conversation, find, all, sound } = await show({}, wireFixtures.minimal);
    expect(find(".menu")).toBeNull();
    conversation.set({ phase: "active", items: [sampleItem("visitor", "Hello")] });
    await settle();
    const items = all("#menu .menu-item:not([hidden])");
    expect(items.map((item) => item.textContent)).toEqual([
      "Photo, video or file",
      "Location",
      "Start new chat",
      "Sound for new messages",
    ]);
    const soundToggle = items.find((item) => item.getAttribute("role") === "menuitemcheckbox")!;
    expect(soundToggle.getAttribute("aria-checked")).toBe("true");
    soundToggle.click();
    expect(sound.setMuted).toHaveBeenCalledWith(true);
    expect(soundToggle.getAttribute("aria-checked")).toBe("false");
  });

  it("sound is allowed by the first message", async () => {
    const first = await show({});
    expect(first.sound.allow).not.toHaveBeenCalled();
    first.type("Hello");
    first.submit();
    expect(first.sound.allow).toHaveBeenCalledOnce();
  });

  it("sound is allowed when the Visitor opens a chat that is there already", async () => {
    const { sound } = await show({ phase: "active" });
    expect(sound.allow).toHaveBeenCalledOnce();
  });

  it("asks before it starts a new chat", async () => {
    const { all, find, button } = await show({ phase: "active", items: [sampleItem("visitor", "Hello")] });
    find('[aria-label="Chat menu"]')!.click();
    button("Start new chat")!.click();
    expect(find(".confirm")!.hidden).toBe(false);
    button("Cancel")!.click();
    await settle();
    expect(find(".message")).not.toBeNull();
    find('[aria-label="Chat menu"]')!.click();
    button("Start new chat")!.click();
    all(".confirm .primary")[0]!.click();
    await settle();
    expect(find(".message")).toBeNull();
    expect(find(".confirm")!.hidden).toBe(true);
  });
});

const startNewChatIn = (container: HTMLElement) => {
  container.querySelector<HTMLElement>('[aria-controls="menu"]')!.click();
  [...container.querySelectorAll<HTMLElement>("#menu button")].find((b) => b.textContent === "Start new chat")!.click();
};

it("a reset question from the first conversation cannot revoke the next one", async () => {
  const world = new World();
  const first = world.tab();
  const other = world.tab();
  const { host, panel, container } = setup(first.chat);
  try {
    first.chat.send("First conversation");
    other.chat.open();
    await world.advance(500);
    startNewChatIn(container);
    const question = container.querySelector<HTMLElement>(".confirm")!;
    expect(question.hidden).toBe(false);
    other.chat.reset();
    await world.advance(500);
    other.chat.send("Next conversation");
    await world.advance(500);
    expect(world.api.leads).toHaveLength(2);
    expect(first.texts).toEqual(["Next conversation"]);
    if (!question.hidden) question.querySelector<HTMLElement>(".primary")!.click();
    await world.advance(500);
    expect(world.api.leads[1]!.over).toBeNull();
  } finally {
    panel.unmount?.();
    host.remove();
  }
});

it("the reset question stays when the first message of the same conversation is accepted, and counts", async () => {
  const world = new World();
  const tab = world.tab();
  const { host, panel, container } = setup(tab.chat);
  try {
    world.latency = () => 1000;
    tab.chat.send("First message");
    await world.advance(100);
    startNewChatIn(container);
    const question = container.querySelector<HTMLElement>(".confirm")!;
    expect(tab.chat.secret()).toBeNull();
    await world.advance(5000);
    expect(tab.chat.secret()).not.toBeNull();
    expect(question.hidden).toBe(false);
    question.querySelector<HTMLElement>(".primary")!.click();
    await world.advance(5000);
    expect(world.api.leads[0]!.over).not.toBeNull();
    expect(tab.texts).toEqual([]);
  } finally {
    panel.unmount?.();
    host.remove();
  }
});

it("the reset question stays when another tab delivers the first message", async () => {
  const world = new World();
  const first = world.tab();
  const { container, panel, host } = setup(first.chat);
  world.lose("request", "POST /conversations", 1);
  first.chat.send("First message");
  await world.advance(15);
  startNewChatIn(container);
  const question = container.querySelector<HTMLElement>(".confirm")!;
  expect(question.hidden).toBe(false);
  // This tab sleeps, and another one takes over
  first.suspend();
  const other = world.tab();
  await world.advance(60_000);
  expect(other.texts).toEqual(["First message"]);
  first.resume();
  for (let i = 0; i < 40; i++) {
    await world.advance(5);
    expect(question.hidden).toBe(false);
  }
  expect(first.texts).toEqual(["First message"]);
  panel.unmount?.();
  host.remove();
});

it("a tap on the reset question of a tab that has not heard of the next conversation leaves that one alone", async () => {
  const world = new World();
  const first = world.tab();
  const other = world.tab();
  const { container, panel, host } = setup(first.chat);
  first.chat.send("First conversation");
  await world.advance(500);
  startNewChatIn(container);
  first.suspend();
  other.chat.open();
  await world.advance(500);
  other.chat.reset();
  other.chat.send("Next conversation");
  await world.advance(500);
  expect(world.api.leads).toHaveLength(2);
  const question = container.querySelector<HTMLElement>(".confirm")!;
  expect(question.hidden).toBe(false);
  question.querySelector<HTMLElement>(".primary")!.click();
  first.resume();
  await world.advance(5000);
  expect(world.api.leads[1]!.over).toBeNull();
  expect(first.texts).toEqual(["Next conversation"]);
  panel.unmount?.();
  host.remove();
});

it("a rate countdown ends when the panel is removed", () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { panel, host } = setup(sampleConversation({ limitedUntil: Date.now() + 5000 }));
  try {
    expect(vi.getTimerCount()).toBe(1);
    panel.unmount?.();
    host.remove();
    vi.advanceTimersByTime(60000);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    host.remove();
  }
});

it("the reset question closes when another tab removes a pending first text", async () => {
  const first = sampleItem("visitor", "Waiting", { status: "sending", id: null });
  const chat = sampleConversation({ phase: "welcome", items: [first] });
  const { container, find, panel } = setup(chat);
  startNewChatIn(container);
  expect(find(".confirm")!.hidden).toBe(false);
  chat.set({ items: [] });
  await settle();
  expect(find(".confirm")!.hidden).toBe(true);
  panel.unmount?.();
});

describe("typing cursor and waiting text (rule 8, D11)", () => {
  const WAITING = "You can go on browsing. A number at the chat button tells you when there's an answer.";

  it("shows the accent cursor visually while keeping the screen-reader typing text", async () => {
    const { conversation, find, panel } = await show({ phase: "active", items: [sampleItem("visitor", "Hello")] });
    const wait = find(".wait")!;
    expect(wait.hidden).toBe(true);
    expect(wait.querySelector(".stroke")!.getAttribute("aria-hidden")).toBe("true");
    expect(wait.querySelector(".sr-only")!.textContent).toBe("Acme Support is typing…");
    conversation.set({ businessTyping: true });
    await settle();
    expect(wait.hidden).toBe(false);
    conversation.set({ businessTyping: false });
    await settle();
    expect(wait.hidden).toBe(true);
    panel.unmount?.();
  });

  it("counts 6 s from acceptance, announces once per page load, survives close/reopen, and stays off for blocked states", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const sending = sampleItem("visitor", "Hello", { status: "sending", id: null });
      const chat = sampleConversation({ phase: "active", items: [sending] });
      const { find, said, panel } = setup(chat);
      const later = find(".later")!;
      const flush = async (ms: number) => {
        await Promise.resolve();
        vi.advanceTimersByTime(ms);
        await Promise.resolve();
      };

      // Does not count while sending, failed, offline, unavailable or limited
      await flush(10_000);
      expect(later.hidden).toBe(true);
      for (const blocked of [
        { items: [{ ...sending, status: "failed" as const }] },
        { items: [{ ...sending, status: "sent" as const }], isOnline: false },
        { items: [{ ...sending, status: "sent" as const }], isOnline: true, isAvailable: false },
        {
          items: [{ ...sending, status: "sent" as const }],
          isAvailable: true,
          limitedUntil: Date.now() + 60_000,
        },
      ]) {
        chat.set(blocked);
        await flush(10_000);
        expect(later.hidden).toBe(true);
      }

      // Starts counting once accepted and unobstructed
      chat.set({ limitedUntil: null, items: [{ ...sending, status: "sent" }] });
      await flush(5900);
      expect(later.hidden).toBe(true);
      await flush(200);
      expect(later.hidden).toBe(false);
      expect(later.textContent).toBe(WAITING);
      expect(said().filter((line) => line === WAITING)).toHaveLength(1);

      // Closing and reopening while still unanswered keeps it visible without announcing again
      panel.hide();
      panel.open(true);
      await flush(0);
      expect(later.hidden).toBe(false);
      expect(said().filter((line) => line === WAITING)).toHaveLength(0);

      // Typing cursor clears it; later waits on the same page load show status only
      chat.set({ businessTyping: true });
      await flush(0);
      expect(later.hidden).toBe(true);
      chat.set({ businessTyping: false, items: [{ ...sending, status: "sent" }, sampleItem("business", "Hi!")] });
      await flush(0);

      // Closing and reopening still remembers that the first wait of this page load already happened
      panel.hide();
      panel.open(true);
      const second = sampleItem("visitor", "Another question", { status: "delivered" });
      chat.set({ items: [...chat.getState().items, second] });
      await flush(10_000);
      expect(later.hidden).toBe(true);
      expect(said().filter((line) => line === WAITING)).toHaveLength(0);

      panel.unmount?.();
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats reopening after a fresh page load with an old unanswered message as a first wait, and clears timers on unmount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const old = sampleItem("visitor", "Anyone there?", { status: "read" });
      const chat = sampleConversation({ phase: "active", items: [old] });
      const { find, said, panel } = setup(chat);
      await Promise.resolve();
      vi.advanceTimersByTime(6000);
      await Promise.resolve();
      expect(find(".later")!.hidden).toBe(false);
      expect(said()).toContain(WAITING);

      // Answer removes it
      chat.set({ items: [old, sampleItem("business", "Yes, right here!")] });
      await Promise.resolve();
      expect(find(".later")!.hidden).toBe(true);
      panel.unmount?.();

      // Unmounting while timer is pending leaves zero timers
      document.body.innerHTML = "";
      const pending = sampleConversation({ phase: "active", items: [old] });
      const second = setup(pending);
      await Promise.resolve();
      second.panel.unmount?.();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("message details", () => {
  it("shows a first name once per run and announces it on every new reply", async () => {
    const ada = () => sampleItem("business", "Yes", { senderName: "<Ada>" });
    const first = ada(),
      next = ada(),
      automatic = sampleItem("business", "Thank you");
    const { conversation, find, all, said } = await show({ phase: "active", items: [first] });
    const items = [first, next, automatic, ada()];
    conversation.set({ items: items.slice(0, 2) });
    await settle();
    expect(said()).toContain("<Ada>: Yes");
    conversation.set({ items });
    await settle();
    expect(all("bdi.person").map((node) => node.textContent)).toEqual(["<Ada>", "<Ada>"]);
    expect(find(".person ada")).toBeNull();
    const bubble = find(".business .bubble");
    conversation.set({
      items: [{ ...first, senderName: undefined }, next, automatic, { ...items[3]!, senderName: "Jo" }],
    });
    await settle();
    expect(find(".business .bubble")).toBe(bubble);
    expect(all(".business > bdi:not(.break)").map((node) => node.textContent)).toEqual([
      "Acme Support",
      "<Ada>",
      "Acme Support",
      "Jo",
    ]);
    expect(all(".person").map((node) => node.textContent)).toEqual(["<Ada>", "Jo"]);
  });
  it("rechecks the first day at midnight, and gaps when earlier messages arrive", async () => {
    vi.useFakeTimers();
    try {
      const at = (hours: number, minutes: number) =>
        sampleItem("business", "Hello", { createdAt: new Date(2026, 1, 1, hours, minutes).toISOString() });
      vi.setSystemTime(new Date(2026, 1, 1, 23, 59, 59));
      const items = [at(22, 0), at(23, 0), at(23, 59)];
      const { panel, conversation, all } = setup(sampleConversation({ items }));
      expect(all(".break")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1010);
      expect(all(".break")).toHaveLength(2);
      conversation.set({ items: [at(21, 59), ...items, at(24, 0)] });
      await vi.advanceTimersByTimeAsync(20);
      expect(all(".message").map((node) => !!node.querySelector(".break"))).toEqual([true, false, true, false, true]);
      panel.unmount?.();
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps a failure and its actions when another message follows", async () => {
    const failed = sampleItem("visitor", "First", { status: "failed", canRetry: true });
    const { find } = await show({ items: [failed, sampleItem("visitor", "Second")] });
    expect(find(".past .failure")).toBeTruthy();
    expect(find(".past .retry")?.textContent).toBe("Try again");
  });
});
