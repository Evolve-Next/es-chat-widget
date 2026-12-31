/** Files, voice notes, choices, dates, locations and reactions on the screen, with everything behind them standing still. */
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import messages from "../../../contract/webchat/v1/fixtures/visitor/messages.json";
import contractLimits from "../../../contract/webchat/v1/limits.json";
import schemas from "../../../contract/webchat/v1/schemas.json";
import { calendar } from "../../../src/webchat/actions";
import { createCalendarView } from "../../../src/webchat/app/calendar-view";
import { mountPanel } from "../../../src/webchat/app/panel";
import { readSettings } from "../../../src/webchat/contract";
import type { Features } from "../../../src/webchat/contract/features";
import { wireFixtures } from "../../../src/webchat/contract/fixtures";
import type { ChatItem, Conversation, ConversationState } from "../../../src/webchat/conversation";
import type { Content, Media, Question } from "../../../src/webchat/conversation/message";
import type { SampleConversation } from "../../../src/webchat/dev/sample-conversation";
import { sampleConversation, sampleItem } from "../../../src/webchat/dev/sample-conversation";
import type { SampleMedia } from "../../../src/webchat/dev/sample-media";
import { ALL_FEATURES, sampleMedia, sampleUpload } from "../../../src/webchat/dev/sample-media";
import type { Media as ChatMedia } from "../../../src/webchat/media";
import { problem } from "../../webchat/fake-api";
import { MediaTab } from "../../webchat/media-world";
import { World } from "../../webchat/world";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** A chat that is left open goes on drawing after its page is gone. */
const mounted: (() => void)[] = [];
afterEach(() => {
  for (const stop of mounted.splice(0)) stop();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const ALLOWED = { canStart: true, canSend: true, canUpload: true, canReact: true, canSubmitCsat: true };

const mount = async <C extends Conversation, M extends ChatMedia = SampleMedia>(
  conversation: C,
  provided?: M,
  {
    features = {},
    geolocation,
  }: { features?: Partial<Features>; geolocation?: Pick<Geolocation, "getCurrentPosition"> } = {},
) => {
  const media = (provided ?? sampleMedia()) as M;
  const element = document.createElement("div");
  document.body.append(element);
  const container = document.createElement("div");
  element.attachShadow({ mode: "open" }).append(container);
  const frame = {
    container,
    addStyles: () => {},
    settings: wireFixtures.default,
    requestClose: vi.fn(),
    remove: vi.fn(),
  };
  const sound = { allow() {}, play() {}, isMuted: () => false, setMuted() {} };
  const panel = mountPanel(frame, readSettings(frame.settings)!, conversation, sound, {
    media,
    features: { ...ALL_FEATURES, ...features },
    geolocation,
  });
  mounted.push(() => panel.unmount?.());
  panel.open(true);
  await settle();
  const visible = (node: Element) => !node.closest("[hidden]");
  const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].filter(visible);
  const find = (selector: string) => all(selector)[0] ?? null;
  /** By its accessible name. */
  const button = (name: string | RegExp) =>
    all("button").find((each) => {
      const label = each.getAttribute("aria-label") ?? each.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  const press = (key: string) => {
    const target = element.shadowRoot!.activeElement ?? container;
    const event = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, composed: true });
    target.addEventListener("keydown", (dispatched) => panel.handleKey(dispatched as KeyboardEvent), { once: true });
    target.dispatchEvent(event);
  };
  return {
    host: element,
    container,
    all,
    find,
    button,
    press,
    panel,
    frame,
    media,
    conversation,
    said: () => [...container.querySelectorAll("[aria-live=polite] p")].map((line) => line.textContent),
    active: () => element.shadowRoot!.activeElement as HTMLElement | null,
  };
};

const active = (items: ChatItem[], more: Partial<ConversationState> = {}): SampleConversation =>
  sampleConversation({ phase: "active", connection: "live", capabilities: ALLOWED, items, ...more });

const file = (more: Partial<Media> = {}): Media => ({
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
  ...more,
});
const received = (content: Content, more: Partial<ChatItem> = {}) => sampleItem("business", content, more);
const words = { header: null, body: "Which one?", footer: null };
const ask = (question: Question, more: Partial<Extract<Content, { type: "prompt" }>> = {}): Content => ({
  type: "prompt",
  question,
  state: "open",
  selectedOptionId: null,
  ...words,
  ...more,
});
const options = (...titles: string[]) => titles.map((title) => ({ id: title.toLowerCase(), title }));

/** Everything counts as in view. */
const inView = () =>
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      #run: (entries: { isIntersecting: boolean }[]) => void;
      constructor(run: (entries: { isIntersecting: boolean }[]) => void) {
        this.#run = run;
      }
      observe() {
        this.#run([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );

/** The sounds and videos that play now, as far as the chat asked for it. Without its address one stops too. */
const playback = () => {
  const playing = new Set<HTMLMediaElement>();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    playing.add(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    playing.delete(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) {
    playing.delete(this);
  });
  return playing;
};

describe("received files", () => {
  const sound = () => received({ type: "audio", media: file({ id: "sound", voice: true, durationSeconds: 7 }) });
  const clip = () => received({ type: "video", media: file({ id: "clip" }) });
  const ready = (inline: "audio" | "video" | "image") =>
    ({ state: "ready", url: `blob:${inline}`, inline, size: 1 }) as const;

  it.each(["its message is gone", "the chat is removed"])("a sound stops when %s", async (when) => {
    const playing = playback();
    const conversation = active([sound()]);
    const { button, panel } = await mount(conversation, sampleMedia({ sound: ready("audio") }));
    button("Play: Voice message")!.click();
    expect(playing.size).toBe(1);
    if (when === "the chat is removed") panel.unmount!();
    else conversation.set({ items: [] });
    await settle();
    expect(playing.size).toBe(0);
  });

  it.each([
    ["sound", sound, "Play: Voice message", "audio"],
    ["clip", clip, "Play: Video", "video"],
  ] as const)("a %s that is still loading when the chat is minimised does not start", async (id, item, name, kind) => {
    const playing = playback();
    const media = sampleMedia();
    const { button, panel, find } = await mount(active([item()]), media);
    button(name)!.click();
    panel.hide();
    media.setFile(id, ready(kind));
    expect(playing.size).toBe(0);
    // Nor when somebody opens the chat again
    panel.open(false);
    await settle();
    expect(playing.size).toBe(0);
    if (id === "clip") expect(find("video")).not.toBeNull();
    else {
      button(name)!.click();
      expect(playing.size).toBe(1);
    }
  });

  it("Play pressed again on a video that was still loading when the chat was minimised plays it", async () => {
    const playing = playback();
    const media = sampleMedia();
    const { button, panel, find } = await mount(active([clip()]), media);
    button("Play: Video")!.click();
    panel.hide();
    panel.open(false);
    await settle();
    button("Play: Video")!.click();
    media.setFile("clip", ready("video"));
    expect([...playing]).toEqual([find("video")]);
  });

  it("a photo on the whole screen closes when its message is gone", async () => {
    inView();
    const conversation = active([received({ type: "image", media: file({ id: "photo" }) })]);
    const { button, find, container } = await mount(conversation, sampleMedia({ photo: ready("image") }));
    button("View photo")!.click();
    expect(find(".viewer img")).not.toBeNull();
    conversation.set({ items: [] });
    await settle();
    expect(find(".viewer")).toBeNull();
    expect(container.querySelector(".panel")!.hasAttribute("inert")).toBe(false);
  });

  it("asks for the small image only, and for the picture itself when it is opened", async () => {
    inView();
    const media = sampleMedia({
      small: { state: "ready", url: "blob:small", inline: "image", size: 1 },
      large: { state: "ready", url: "blob:large", inline: "image", size: 1 },
    });
    const view = vi.spyOn(media.files, "view");
    const item = received({ type: "image", media: file({ id: "large", previewId: "small", caption: "*Front* view" }) });
    const { find, button, press, active: focus, container } = await mount(active([item]), media);
    expect(view.mock.calls.map(([{ id }]) => id)).toEqual(["small"]);
    expect(find(".caption strong")!.textContent).toBe("Front");
    const opener = button(/^View photo/)!;
    opener.focus();
    opener.click();
    expect(find(".viewer img")!.getAttribute("src")).toBe("blob:large");
    expect(container.querySelector(".panel")!.hasAttribute("inert")).toBe(true);
    // Escape closes the picture and not the chat
    press("Escape");
    expect(find(".viewer")).toBeNull();
    expect(focus()).toBe(opener);
    expect(container.querySelector(".panel")!.hasAttribute("inert")).toBe(false);
  });

  it("a large photo that did not load can be tried again", async () => {
    inView();
    const media = sampleMedia({
      small: { state: "ready", url: "blob:small", inline: "image", size: 1 },
      large: { state: "failed" },
    });
    const item = received({ type: "image", media: file({ id: "large", previewId: "small" }) });
    const { button, find } = await mount(active([item]), media);
    button("View photo")!.click();
    expect(find(".viewer")!.textContent).toContain("This attachment could not be loaded. Please try again.");
    button("Try again")!.click();
    expect(media.calls).toEqual(["retry file large"]);
    media.setFile("large", { state: "ready", url: "blob:large", inline: "image", size: 1 });
    expect(find(".viewer img")!.getAttribute("src")).toBe("blob:large");
  });

  it("offers a picture that is none, and one without a small image, in another way", async () => {
    inView();
    const media = sampleMedia({
      page: { state: "ready", url: "blob:page", inline: null, size: 1 },
      small: { state: "unavailable" },
    });
    const { all, button } = await mount(
      active([
        received({ type: "image", media: file({ id: "page", filename: "evil.svg", mimeType: "image/svg+xml" }) }),
        received({ type: "image", media: file({ id: "large", previewId: "small" }) }),
      ]),
      media,
    );
    button("View photo")!.click();
    expect(all("img")).toHaveLength(0);
    expect(button("Download evil.svg.bin")).toBeDefined();
    expect(button("View photo")).toBeDefined();
  });

  it("says when a file is gone, and lets the Visitor try one again that did not load", async () => {
    inView();
    const media = sampleMedia({ broken: { state: "failed" } });
    const { all, button, container } = await mount(
      active([
        received({ type: "video", media: file({ available: false, caption: "Demo" }) }),
        received({ type: "image", media: file({ id: "broken" }) }),
      ]),
      media,
    );
    expect(all(".bubble").map((bubble) => bubble.textContent)).toContain("This attachment is no longer availableDemo");
    button("View photo")!.click();
    expect(container.textContent).toContain("This attachment could not be loaded. Please try again.");
    const again = button("Try again")!;
    again.focus();
    again.click();
    expect(media.calls).toEqual(["retry file broken"]);
    media.setFile("broken", { state: "unavailable" });
    expect(all(".file-gone")).toHaveLength(2);
  });

  it("saves a document under a safe name, after one tap", async () => {
    const clicks: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(`${this.download} ${this.getAttribute("href")}`);
    });
    const media = sampleMedia();
    const document_ = file({ filename: "‮fdp.exe", mimeType: "application/pdf", size: 245_760 });
    const { button, find } = await mount(active([received({ type: "document", media: document_ })]), media);
    expect(find(".file-facts")!.textContent).toBe("PDF · 240 KB");
    const download = button("Download fdp.exe.pdf")!;
    download.click();
    download.click();
    expect(clicks).toEqual([]);
    media.setFile("file", { state: "ready", url: "blob:brief", inline: null, size: 1 });
    expect(clicks).toEqual(["fdp.exe.pdf blob:brief"]);
    download.click();
    expect(clicks).toHaveLength(2);
  });

  it("loads a sound only when somebody wants to hear it", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const media = sampleMedia();
    const view = vi.spyOn(media.files, "view");
    const { button, find } = await mount(
      active([received({ type: "audio", media: file({ voice: true, durationSeconds: 7.2 }) })]),
      media,
    );
    expect(view).not.toHaveBeenCalled();
    expect(find(".time")!.textContent).toBe("0:07");
    button("Play: Voice message")!.click();
    expect(view).toHaveBeenCalledTimes(1);
    expect(button("Pause: Voice message")).toBeDefined();
    media.setFile("file", { state: "failed" });
    expect(find(".file-problem")!.textContent).toContain("could not be loaded");
    button("Play: Voice message")!.click();
    expect(media.calls).toEqual(["retry file file"]);
  });

  it("says no length that it does not know", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const sound = received({ type: "audio", media: file({ voice: true, durationSeconds: null }) });
    const { button, find } = await mount(active([sound]));
    expect(find(".time")!.textContent).toBe("");
    button("Play: Voice message")!.click();
    expect(find(".time")!.textContent).toBe("0:00");
    expect(find(".seek")!.getAttribute("aria-valuetext")).toBe("0:00");
  });

  it("shows a place on a drawn map, and asks nobody for a real one", async () => {
    const place = { latitude: 28.6129, longitude: 77.2295, name: "India Gate", address: "New Delhi" };
    const { find, container } = await mount(active([received({ type: "location", ...place })]));
    expect(find(".bubble a")!.getAttribute("href")).toBe(
      "https://www.google.com/maps/search/?api=1&query=28.6129%2C77.2295",
    );
    expect(container.querySelector(".map img, iframe")).toBeNull();
  });

  it.each([
    ["India Gate", "New Delhi", ["Location: India Gate", "New Delhi"], "Location: India Gate: New Delhi"],
    ["India Gate", null, ["Location: India Gate", "28.6129, 77.2295"], "Location: India Gate: 28.6129, 77.2295"],
    [null, "New Delhi", ["Location: Location", "New Delhi"], "Location: New Delhi"],
    [null, null, ["Location: Location", "28.6129, 77.2295"], "Location: 28.6129, 77.2295"],
  ])("a place named %s at %s: words say where it is, the drawing nothing", async (name, address, lines, heard) => {
    const conversation = active([sampleItem("business", "Hi!")]);
    const { all, find, said } = await mount(conversation);
    const place = received({ type: "location", latitude: 28.6129, longitude: 77.2295, name, address });
    conversation.set({ items: [...conversation.getState().items, place] });
    await settle();
    const map = find(".map")!;
    expect(map.getAttribute("aria-hidden")).toBe("true");
    expect(map.textContent).toBe("");
    expect(map.matches("[aria-label], [title], [role], :has([aria-label], [title], title)")).toBe(false);
    expect(
      all(".bubble p")
        .map((line) => line.textContent)
        .slice(-2),
    ).toEqual(lines);
    expect(said()).toContain(`Acme Support: ${heard}`);
  });

  it("a message that cannot be drawn leaves the others usable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = received({ type: "location" } as unknown as Content);
    const strange = received({ type: "hologram" } as unknown as Content);
    const { all } = await mount(active([broken, strange, received({ type: "text", text: "Still here" })]));
    expect(all(".message .bubble").map((bubble) => bubble.textContent)).toEqual([
      "This message cannot be displayed. Please refresh the chat.",
      "This message cannot be displayed. Please refresh the chat.",
      "Still here",
    ]);
  });
});

describe("choices", () => {
  it.each(["button", "csat"] as const)("%s: one tap answers, and choices hide once answered", async (kind) => {
    const item = received(ask({ kind, options: options("Pro", "Basic") }));
    const conversation = active([item]);
    const send = vi.spyOn(conversation, "send").mockReturnValue("key");
    const { button, all, find } = await mount(conversation);
    button("Basic")!.focus();
    button("Basic")!.click();
    const type = kind === "csat" ? "csat_reply" : "button_reply";
    expect(send.mock.calls).toEqual([
      [{ type: "interactive", reply_to: item.id, interactive: { type, [type]: { id: "basic" } } }],
    ]);
    conversation.set({
      items: [{ ...item, content: { ...item.content, state: "answered", selectedOptionId: "basic" } as Content }],
    });
    await settle();
    expect(all(".choice")).toEqual([]);
    expect(find("textarea")).not.toBeNull();
  });

  it("shows and says the header, and shows the footer", async () => {
    const question: Question = { kind: "button", options: options("Pro") };
    const conversation = active([received({ type: "text", text: "Hi!" })]);
    const { all, said } = await mount(conversation);
    const item = received(ask(question, { header: "Spring offer", footer: "Without tax" }));
    conversation.set({ items: [...conversation.getState().items, item] });
    await settle();
    expect(all(".bubble p").map((line) => line.textContent)).toEqual(["Spring offer", "Which one?", "Without tax"]);
    expect(said()).toContain("Acme Support: Spring offer\nWhich one?\nPro");
  });

  it("a choice that failed brings the choices back with its notice, said once", async () => {
    const item = received(ask({ kind: "button", options: options("Pro", "Basic") }));
    const conversation = active([item]);
    const { said, find, all } = await mount(conversation);
    const choice = {
      type: "interactive",
      reply_to: item.id!,
      interactive: { type: "button_reply", button_reply: { id: "pro" } },
    };
    const content = { type: "outgoing", submission: choice } as unknown as Content;
    const answer = sampleItem("visitor", content, { status: "sending", replyTo: item.id });
    conversation.set({ items: [item, answer] });
    await settle();
    expect(all(".choice")).toEqual([]);
    for (let time = 0; time < 2; time++) {
      conversation.set({ items: [item, { ...answer, status: "failed", failure: "NETWORK", canRetry: true }] });
      await settle();
    }
    const text = "Your choice was not sent. Please choose again.";
    expect(all(".choice").map((c) => c.textContent)).toEqual(["Pro", "Basic"]);
    expect(find(".choice-notice")!.textContent).toBe(text);
    expect(said().filter((line) => line === text)).toHaveLength(1);
  });

  it("a list stands inline with its button label as group name, and hides when another tab answers", async () => {
    const question: Question = {
      kind: "list",
      button: "Departments",
      sections: [
        { title: "Shop", options: [{ id: "sales", title: "Sales", description: "Plans and pricing" }] },
        { title: null, options: options("Support") },
      ],
    };
    const item = received(ask(question));
    const conversation = active([item]);
    const { button, find, all, said } = await mount(conversation);
    expect(button("Departments")).toBeUndefined();
    expect(find(".choices")!.getAttribute("aria-label")).toBe("Departments");
    expect(all(".choice").map((row) => row.textContent)).toEqual(["SalesPlans and pricing", "Support"]);
    all(".choice")[0]!.focus();
    conversation.set({
      items: [{ ...item, content: { ...item.content, state: "answered", selectedOptionId: "sales" } as Content }],
    });
    await settle();
    expect(all(".choice")).toEqual([]);
    expect(said()).toContain("Answered in another tab: Sales");
  });

  it("a later message below an open question leaves its choices open", async () => {
    const item = received(ask({ kind: "button", options: options("Pro", "Basic") }));
    const conversation = active([item, received({ type: "text", text: "Take your time." })]);
    const { all } = await mount(conversation);
    expect(all(".choice").map((c) => c.textContent)).toEqual(["Pro", "Basic"]);
  });

  it("the calendar stands inline with only weeks that have offered days, across months, by mouse and keyboard", async () => {
    const dates = ["2027-01-07", "2027-01-15", "2027-02-01"].map((date) => ({ id: date, title: `Day ${date}`, date }));
    const item = received(ask({ kind: "date_picker", timeZone: "Asia/Kolkata", dates }));
    const conversation = active([item]);
    const send = vi.spyOn(conversation, "send").mockReturnValue("key");
    const { all, press, active: focus, find } = await mount(conversation);
    expect(all(".month").map((m) => m.textContent)).toEqual(["January 2027", "February 2027"]);
    expect(all("button.day").map((day) => day.textContent)).toEqual(["7", "15", "1"]);
    expect(find(".zone")!.textContent).toBe("Dates in the time zone Asia/Kolkata");
    // Only the weeks with offered days: Jan weeks of 7 and 15 (2 rows), Feb week of 1 (1 row)
    expect(all("tbody tr")).toHaveLength(3);
    all("button.day")[0]!.focus();
    expect(focus()!.textContent).toBe("7");
    press("ArrowDown");
    expect(focus()!.textContent).toBe("15");
    press("ArrowRight");
    expect(focus()!.getAttribute("aria-label")).toBe("1, Day 2027-02-01");
    press("ArrowUp");
    expect(focus()!.textContent).toBe("15");
    focus()!.click();
    expect(send).toHaveBeenCalledWith({
      type: "interactive",
      reply_to: item.id,
      interactive: { type: "date_reply", date_reply: { id: "2027-01-15" } },
    });
  });
});

describe("reactions", () => {
  it("adds, replaces and removes, on messages of the business only", async () => {
    const theirs = sampleItem("business", "Hi!");
    const conversation = active([sampleItem("visitor", "Hello"), theirs]);
    const send = vi.spyOn(conversation, "send").mockReturnValue("key");
    const { button, all, active: focus, press, find, frame } = await mount(conversation);
    expect(all(".react")).toHaveLength(1);
    const opener = button("React")!;
    opener.click();
    expect(focus()!.textContent).toBe("👍Thumbs up");
    press("ArrowRight");
    expect(focus()!.textContent).toBe("❤️Heart");
    press("Escape");
    expect(find(".emojis")).toBeNull();
    expect(focus()).toBe(opener);
    expect(frame.requestClose).not.toHaveBeenCalled();
    opener.click();
    button("👍Thumbs up")!.click();
    expect(send).toHaveBeenLastCalledWith({ type: "reaction", reaction: { message_id: theirs.id, emoji: "👍" } });
    conversation.set({});
    await settle();
    // At once, before the API knows
    expect(find(".reaction")!.textContent).toContain("👍");
  });

  it("a reaction on its way is no line of the chat", async () => {
    const theirs = sampleItem("business", "Hi!");
    const reaction = { message_id: theirs.id!, emoji: "👍" };
    const { all } = await mount(
      active([
        theirs,
        sampleItem("visitor", { type: "outgoing", submission: { type: "reaction", reaction } } as never),
      ]),
    );
    expect(all(".message")).toHaveLength(1);
  });
});

describe("the live region", () => {
  const TEXT = "Are you still there?";
  const LINE = `Acme Support: ${TEXT}`;
  const arrive = async (conversation: SampleConversation) => {
    conversation.set({ items: [...conversation.getState().items, sampleItem("business", TEXT)] });
    await settle();
  };
  const onPhone = () =>
    vi
      .spyOn(window, "matchMedia")
      .mockImplementation(
        (query) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }) as never,
      );
  const photo = () => received({ type: "image", media: file({ id: "photo" }) });
  const list = () =>
    received(ask({ kind: "list", button: "Pick", sections: [{ title: null, options: options("A") }] }));
  const mountAll = () =>
    mount(
      active([sampleItem("visitor", "Hello"), photo(), list()]),
      sampleMedia({ photo: { state: "ready", url: "blob:p", inline: "image", size: 1 } }),
    );
  /** The regions with the message. WebKit ignores everything outside of the modal dialog that is in front. */
  const heardIn = (container: HTMLElement) => {
    const modals = [...container.querySelectorAll("[aria-modal=true]")].filter(
      (dialog) => !dialog.closest("[hidden], [inert]"),
    );
    return [...container.querySelectorAll("[aria-live=polite]")]
      .filter((region) => region.textContent!.includes(TEXT))
      .map((region) => !region.closest("[inert], [hidden]") && modals.every((dialog) => dialog.contains(region)));
  };
  const fronts: [string, (parts: Awaited<ReturnType<typeof mountAll>>) => void][] = [
    ["the open chat", () => {}],
    ["a photo", ({ button }) => button("View photo")!.click()],
    [
      "the question before a new chat",
      ({ button }) => {
        button("Chat menu")!.click();
        button("Start new chat")!.click();
      },
    ],
  ];

  it.each(fronts.flatMap(([name, show]) => [true, false].map((isPhone) => [name, isPhone, show] as const)))(
    "%s in front, on a phone: %s. A new message is said in there, once",
    async (name, isPhone, show) => {
      inView();
      if (isPhone) onPhone();
      const parts = await mountAll();
      const { container, conversation, said, press } = parts;
      expect(container.querySelector(".panel")!.getAttribute("aria-modal")).toBe(String(isPhone));
      const regions = [...container.querySelectorAll("[aria-live=polite]")];
      show(parts);
      if (name !== "the open chat") expect(container.querySelector("[inert]")).not.toBeNull();
      await arrive(conversation);
      expect(heardIn(container)).toEqual([true]);
      expect(said()).toEqual([LINE]);
      // The same regions all the time: a new one would not be heard
      expect([...container.querySelectorAll("[aria-live=polite]")]).toEqual(regions);
      if (name === "the open chat") return;
      press("Escape");
      await settle();
      expect(container.querySelector("[inert]")).toBeNull();
      expect(said()).toEqual([]);
      show(parts);
      expect(said()).toEqual([]);
    },
  );

  it("does not come back with what it said before the chat was minimised, or meanwhile", async () => {
    const conversation = active([sampleItem("visitor", "Hello")]);
    const { panel, said, media } = await mount(conversation);
    await arrive(conversation);
    expect(said()).toEqual([LINE]);
    panel.hide();
    media.setVoice({ phase: "refused", reason: "denied" });
    panel.open(true);
    await settle();
    expect(said()).toEqual([]);
  });

  it("the messages are none", async () => {
    const { find } = await mountAll();
    expect(find("[role=log]")!.getAttribute("aria-live")).toBe("off");
  });
});

describe("what the Visitor can send", () => {
  const sendItems = (all: (s: string) => HTMLElement[]) =>
    all("#menu [role=menuitem]")
      .map((item) => item.textContent)
      .filter((text) => text === "Photo, video or file" || text === "Location");

  it.each<[string, Partial<ConversationState>, Partial<Features>, boolean, (string | null)[], boolean]>([
    ["nothing before the first message", { phase: "welcome", items: [] }, {}, false, [], false],
    ["everything after it", {}, {}, true, ["Photo, video or file", "Location"], true],
    ["no location when it is off", {}, { location: false }, true, ["Photo, video or file"], true],
    ["no voice note when it is off", {}, { voice: false }, true, ["Photo, video or file", "Location"], false],
    ["only a location when files are off", {}, {}, false, ["Location"], false],
    ["nothing after the end", { ended: { reason: "expired", drafts: [] } }, {}, true, [], false],
  ])("%s", async (_, state, features, isAllowed, items, hasMicrophone) => {
    const conversation = active([sampleItem("visitor", "Hello")], state);
    const media = sampleMedia({}, { uploads: { isAllowed } });
    const { button, all } = await mount(conversation, media, { features });
    expect(Boolean(button("Record a voice message"))).toBe(hasMicrophone);
    button("Chat menu")?.click();
    expect(sendItems(all)).toEqual(items);
  });

  const choose = (container: HTMLElement, files: File[]) => {
    const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
    Object.defineProperty(input, "files", { configurable: true, value: files });
    input.dispatchEvent(new Event("change"));
  };
  const pdf = (name: string) => new File(["x"], name, { type: "application/pdf" });

  it("five files with captions, and why another one does not go", async () => {
    const conversation = active([sampleItem("visitor", "Hello")]);
    const { container, find, all, button, media, said } = await mount(conversation);
    const add = vi.spyOn(media.uploads, "add");
    button("Chat menu")!.click();
    button("Photo, video or file")!.click();
    choose(container, [pdf("a.pdf"), pdf("page.html"), pdf("b.pdf")]);
    expect(find(".composer")).toBeNull();
    expect(all(".picked li")).toHaveLength(2);
    expect(find(".refused")!.textContent).toMatch(/^page\.htmlThis file type is not supported\./);
    choose(container, ["c.pdf", "d.pdf", "e.pdf", "f.pdf"].map(pdf));
    expect(all(".picked li")).toHaveLength(5);
    expect(find(".refused")!.textContent).toBe("f.pdfYou can send up to 5 files at a time.");
    expect(button("Add more files")).toBeUndefined();
    button("Remove b.pdf")!.click();
    const caption = find(".picked textarea") as HTMLTextAreaElement;
    caption.value = "x".repeat(1025);
    caption.dispatchEvent(new Event("input"));
    button("Send 4 files")!.click();
    expect(add).not.toHaveBeenCalled();
    expect(said()).toContain("1 character too long");
    caption.value = " Brief ";
    caption.dispatchEvent(new Event("input"));
    button("Send 4 files")!.click();
    expect(add.mock.calls[0]![0].map(({ file: { name }, caption: text }) => [name, text])).toEqual([
      ["a.pdf", "Brief"],
      ["c.pdf", ""],
      ["d.pdf", ""],
      ["e.pdf", ""],
    ]);
    await settle();
    expect(find(".composer")).not.toBeNull();
    expect(all(".upload")).toHaveLength(4);
    expect(container.querySelector(".tray li, .tray textarea")).toBeNull();
  });

  it("files switched off while they are picked: the draft of the text stays, and the Visitor hears why", async () => {
    const conversation = active([sampleItem("visitor", "Hello")]);
    const { container, find, button, media, all } = await mount(conversation);
    (find("textarea") as HTMLTextAreaElement).value = "My draft";
    button("Chat menu")!.click();
    button("Photo, video or file")!.click();
    choose(container, [pdf("a.pdf")]);
    media.setUploads({ isAllowed: false });
    conversation.set({});
    await settle();
    expect(find(".tray")).toBeNull();
    expect((find("textarea") as HTMLTextAreaElement).value).toBe("My draft");
    expect(find(".problem")!.textContent).toBe("File sharing is off. You can still send text messages.");
    button("Close this note")!.click();
    expect(find(".problem")).toBeNull();
    button("Chat menu")!.click();
    expect(sendItems(all)).toEqual(["Location"]);
  });

  const photo = (name: string) => new File(["x"], name, { type: "image/jpeg" });
  /** The `blob:` addresses that keep a file in memory. */
  const addresses = () => {
    const open = new Set<string>();
    let made = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const url = `blob:${++made}`;
      open.add(url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      expect(open.delete(url), `${url} is revoked once`).toBe(true);
    });
    return open;
  };

  it("keeps a selection while closed and empties even the hidden tray on cancel", async () => {
    const conversation = active([sampleItem("visitor", "Hello")]);
    const { container, find, button } = await mount(conversation);
    choose(container, [pdf("letter.pdf")]);
    const field = find(".tray textarea") as HTMLTextAreaElement;
    field.value = "My caption";
    conversation.set({ isAvailable: false });
    await settle();
    expect(find(".tray")).toBeNull();
    conversation.set({ isAvailable: true });
    await settle();
    expect(find(".tray textarea")).toBe(field);
    expect(field.value).toBe("My caption");
    button("Cancel")!.click();
    expect(container.querySelector(".tray li, .tray textarea")).toBeNull();
  });

  it("files picked for one chat never go to the next one", async () => {
    const conversation = active([sampleItem("visitor", "Hello")]);
    const { container, find, media } = await mount(conversation);
    const add = vi.spyOn(media.uploads, "add");
    choose(container, [pdf("passport.pdf")]);
    expect(find(".tray")).not.toBeNull();
    // Another tab has started a new chat: this one follows, and is active at once
    conversation.secret = () => "another-secret";
    conversation.set({ items: [sampleItem("visitor", "Hi")] });
    await settle();
    expect(find(".tray")).toBeNull();
    expect(container.querySelector(".tray li, .tray textarea")).toBeNull();
    expect(find(".problem")!.textContent).toBe("Your files were not sent.");
    expect(add).not.toHaveBeenCalled();
  });

  it("a reset with files in the tray: they were not sent, whether files are on or not", async () => {
    const conversation = active([sampleItem("visitor", "Hello")]);
    const { container, find, media } = await mount(conversation);
    choose(container, [pdf("passport.pdf")]);
    // Without a conversation nobody can send files
    media.setUploads({ isAllowed: false });
    conversation.reset();
    await settle();
    expect(find(".tray")).toBeNull();
    expect(container.querySelector(".tray li, .tray textarea")).toBeNull();
    expect(find(".problem")!.textContent).toBe("Your files were not sent.");
  });

  it(
    "Send, just after another tab started a new chat, does not upload the files there",
    { timeout: 20_000 },
    async () => {
      const world = new World();
      const me = new MediaTab(world);
      const other = world.tab();
      await me.start();
      const { container, button, find, said } = await mount(me.tab.chat, me.media as never);
      choose(container, [pdf("passport.pdf")]);
      other.chat.open();
      await world.advance(1000);
      // This tab was frozen in the background. Browsers put the tap before the storage events that waited
      me.tab.suspend();
      other.chat.reset();
      other.chat.send("New chat");
      await world.advance(2000);
      expect(world.api.leads).toHaveLength(2);
      button("Send 1 file")!.click();
      expect(me.uploads).toEqual([]);
      expect(find(".tray")).toBeNull();
      expect(said().at(-1)).toBe("Your files were not sent.");
      me.tab.resume();
      await world.advance(20_000);
      await settle();
      expect(world.api.count("POST /uploads")).toBe(0);
      expect(find(".problem")!.textContent).toBe("Your files were not sent.");
      expect(world.api.violations).toEqual([]);
    },
  );

  it("removing the first of several files moves the focus to the next one", async () => {
    const { container, button, active: focus } = await mount(active([sampleItem("visitor", "Hello")]));
    choose(container, ["a.pdf", "b.pdf", "c.pdf"].map(pdf));
    button("Remove a.pdf")!.focus();
    button("Remove a.pdf")!.click();
    expect(focus()?.getAttribute("aria-label")).toBe("Remove b.pdf");
  });

  it("focus stays in the sheet when a file is removed, and goes home with the last one", async () => {
    const { container, button, active: focus, find } = await mount(active([sampleItem("visitor", "Hello")]));
    choose(container, ["a.pdf", "b.pdf", "c.pdf"].map(pdf));
    const remove = (name: string) => {
      button(`Remove ${name}`)!.focus();
      button(`Remove ${name}`)!.click();
      return focus()?.getAttribute("aria-label");
    };
    expect(remove("b.pdf")).toBe("Remove c.pdf");
    expect(remove("c.pdf")).toBe("Remove a.pdf");
    expect(remove("a.pdf")).toBe("Message");
    expect(find(".tray")).toBeNull();
  });

  it("a picture leaves the memory: removed, not sent, sent, and when the chat is removed", async () => {
    const open = addresses();
    const { container, button, media, panel } = await mount(active([sampleItem("visitor", "Hello")]));
    choose(container, [photo("a.jpg"), photo("b.jpg")]);
    expect(open.size).toBe(2);
    button("Remove a.jpg")!.click();
    expect(open.size).toBe(1);
    button("Cancel")!.click();
    expect(open.size).toBe(0);

    choose(container, [photo("c.jpg"), photo("d.jpg")]);
    button("Send 2 files")!.click();
    // The rows of the uploads show them
    expect(open.size).toBe(2);
    media.setUploads({ items: media.uploads.getState().items.slice(1) });
    expect(open.size).toBe(1);
    panel.unmount!();
    expect(open.size).toBe(0);
  });

  it("a caption is counted in characters, as the API does, and never cut", async () => {
    const { container, find, button, media, said } = await mount(active([sampleItem("visitor", "Hello")]));
    const add = vi.spyOn(media.uploads, "add");
    choose(container, [pdf("a.pdf")]);
    const caption = find(".picked textarea") as HTMLTextAreaElement;
    const write = (text: string) => {
      caption.value = text;
      caption.dispatchEvent(new Event("input"));
    };
    write("🙂".repeat(contractLimits.caption + 1));
    expect(find(".picked .hint")!.textContent).toBe("1,025 / 1,024 · 1 character too long");
    button("Send 1 file")!.click();
    expect(add).not.toHaveBeenCalled();
    expect(said()).toContain("1 character too long");
    const longest = "🙂".repeat(contractLimits.caption);
    write(longest);
    expect(find(".picked .hint")!.textContent).toBe("1,024 / 1,024");
    button("Send 1 file")!.click();
    expect(add.mock.calls[0]![0][0]!.caption).toBe(longest);
  });

  it.each(["name", "address"] as const)(
    "the %s of a place has the limit of the contract, in characters",
    async (which) => {
      const limit = schemas.$defs.Location.properties[which].maxLength;
      const conversation = active([sampleItem("visitor", "Hello")]);
      const send = vi.spyOn(conversation, "send").mockReturnValue("key");
      const {
        button,
        find,
        all,
        said,
        active: focus,
      } = await mount(conversation, sampleMedia(), {
        geolocation: {
          getCurrentPosition: (done) => done({ coords: { latitude: 1, longitude: 2 } } as GeolocationPosition),
        },
      });
      button("Chat menu")!.click();
      button("Location")!.click();
      const field = all(".location-sheet textarea")[which === "name" ? 0 : 1] as HTMLTextAreaElement;
      field.value = "🙂".repeat(limit + 1);
      button("Send location")!.click();
      expect(send).not.toHaveBeenCalled();
      expect(said()).toContain("1 character too long");
      expect(focus()).toBe(field);
      expect(find(".sheet-problem")).toBeNull();
      field.value = "🙂".repeat(limit);
      button("Send location")!.click();
      expect(send).toHaveBeenCalledWith({
        type: "location",
        location: { latitude: 1, longitude: 2, [which]: "🙂".repeat(limit) },
      });
    },
  );

  describe("the note above the message field", () => {
    const refuses = {
      getCurrentPosition: (_: PositionCallback, no?: PositionErrorCallback | null) =>
        no?.({ code: 1, message: "" } as GeolocationPositionError),
    };

    it("says why the location failed, also after the microphone was refused", async () => {
      const media = sampleMedia();
      const conversation = active([sampleItem("visitor", "Hello")]);
      const { button, find, said } = await mount(conversation, media, { geolocation: refuses });
      media.setVoice({ phase: "refused", reason: "denied" });
      expect(find(".problem")!.textContent).toContain("The microphone is blocked");
      button("Chat menu")!.click();
      button("Location")!.click();
      await settle();
      expect(find(".problem")!.textContent).toContain("Your location is blocked");
      expect(said().at(-1)).toContain("Your location is blocked");
    });

    it("says that files were switched off, also after the microphone was refused", async () => {
      const media = sampleMedia();
      const conversation = active([sampleItem("visitor", "Hello")]);
      const { container, find } = await mount(conversation, media);
      media.setVoice({ phase: "refused", reason: "denied" });
      choose(container, [pdf("a.pdf")]);
      media.setUploads({ isAllowed: false });
      conversation.set({});
      await settle();
      expect(find(".tray")).toBeNull();
      expect(find(".problem")!.textContent).toContain("File sharing is off");
    });

    it.each(["Record a voice message", "Photo, video or file", "Location"])(
      "goes with the next try: %s",
      async (what) => {
        const media = sampleMedia();
        const { button, find } = await mount(active([sampleItem("visitor", "Hello")]), media, {
          geolocation: { getCurrentPosition: () => {} },
        });
        media.setVoice({ phase: "refused", reason: "denied" });
        expect(find(".problem")).not.toBeNull();
        if (what !== "Record a voice message") button("Chat menu")!.click();
        button(what)!.click();
        expect(find(".problem")).toBeNull();
      },
    );

    it("that files are off goes when they are on again", async () => {
      const media = sampleMedia();
      const conversation = active([sampleItem("visitor", "Hello")]);
      const { container, find, button } = await mount(conversation, media);
      choose(container, [pdf("a.pdf")]);
      media.setUploads({ isAllowed: false });
      conversation.set({});
      await settle();
      expect(find(".problem")!.textContent).toContain("File sharing is off");
      media.setUploads({ isAllowed: true });
      conversation.set({});
      await settle();
      expect(button("Chat menu")).toBeDefined();
      expect(find(".problem")).toBeNull();
    });

    it("another note stays when files are on", async () => {
      const media = sampleMedia();
      const conversation = active([sampleItem("visitor", "Hello")]);
      const { find } = await mount(conversation, media);
      media.setVoice({ phase: "refused", reason: "denied" });
      conversation.set({});
      await settle();
      expect(find(".problem")!.textContent).toContain("The microphone is blocked");
    });

    it("of the last chat does not stand in the next one", async () => {
      const media = sampleMedia();
      const conversation = active([sampleItem("visitor", "Hello")]);
      const { find } = await mount(conversation, media);
      media.setVoice({ phase: "refused", reason: "denied" });
      conversation.reset();
      await settle();
      expect(conversation.getState().phase).toBe("welcome");
      expect(find(".problem")).toBeNull();
    });

    it.each(["Your files were not sent.", "Your recording was not sent."])(
      "what went down with the last chat is still there in the next one: %s",
      async (text) => {
        const media = sampleMedia();
        const conversation = active([sampleItem("visitor", "Hello")]);
        const { container, find } = await mount(conversation, media);
        if (text.includes("files")) choose(container, [pdf("a.pdf")]);
        else {
          media.setVoice({ phase: "preview", url: "blob:voice", durationMs: 7200, stoppedBy: "visitor" });
          media.setVoice({ phase: "idle" });
        }
        conversation.reset();
        await settle();
        expect(find(".problem")!.textContent).toBe(text);
        conversation.send("A new chat");
        await settle();
        expect(find(".problem")!.textContent).toBe(text);
      },
    );

    it("says the same reason a second time", async () => {
      const media = sampleMedia();
      const { said } = await mount(active([sampleItem("visitor", "Hello")]), media);
      for (let time = 0; time < 2; time++) media.setVoice({ phase: "refused", reason: "unsupported" });
      expect(said().filter((line) => line!.startsWith("Your browser cannot record"))).toHaveLength(2);
    });
  });

  it("each file has its own progress, retry and cancel", async () => {
    const waiting = sampleUpload({ name: "a.pdf" });
    const failed = sampleUpload({ name: "b.pdf", state: "failed", failure: "NETWORK", canRetry: true });
    const final = sampleUpload({ name: "c.pdf", state: "failed", failure: "FILE_ENCRYPTED" });
    const media = sampleMedia({}, { uploads: { items: [waiting, failed, final] } });
    const { all, button, find, said } = await mount(active([sampleItem("visitor", "Hello")]), media);
    expect(all(".upload")).toHaveLength(3);
    expect(all(".upload")[2]!.textContent).toContain("protected with a password");
    expect(button("Try again: c.pdf")).toBeUndefined();
    button("Try again: b.pdf")!.click();
    button("Remove: c.pdf")!.click();
    expect(media.calls).toEqual([`retry upload ${failed.key}`, `cancel ${final.key}`]);
    media.setUploads({ items: [{ ...waiting, state: "uploading", progress: 0.4 }, failed] });
    expect(find("[role=progressbar]")!.getAttribute("aria-valuenow")).toBe("40");
    expect(find(".upload .status")!.textContent).toBe("Uploading 40%");
    media.setUploads({ items: [{ ...waiting, state: "checking", progress: 1 }, failed] });
    expect(find(".upload .status")!.textContent).toBe("Checking file…");
    expect(said()).toContain("Checking file…");
    media.setUploads({ items: [], unsent: 2 });
    await settle();
    expect(find(".unsent p")!.textContent).toBe("2 files were not sent.");
    button("OK")!.click();
    expect(find(".unsent")).toBeNull();
  });

  it("a file that has to wait says until when", async () => {
    const pausedUntil = new Date().setHours(23, 59, 0, 0);
    const media = sampleMedia({}, { uploads: { items: [sampleUpload()], pausedUntil } });
    const { find } = await mount(active([sampleItem("visitor", "Hello")]), media);
    expect(find(".upload .status")!.textContent).toBe("Waiting until 11:59 PM");
    media.setUploads({ pausedUntil: null });
    expect(find(".upload .status")!.textContent).toBe("Waiting");
  });

  it("an upload that failed is said by its name, once", async () => {
    const upload = sampleUpload({ name: "brief.pdf", state: "uploading" });
    const media = sampleMedia({}, { uploads: { items: [upload] } });
    const { said } = await mount(active([sampleItem("visitor", "Hello")]), media);
    for (let time = 0; time < 2; time++) {
      media.setUploads({ items: [{ ...upload, state: "failed", failure: "NETWORK", canRetry: true }] });
    }
    const text = "brief.pdf: The file was not sent. Check your connection and try again.";
    expect(said().filter((line) => line === text)).toHaveLength(1);
  });

  it("a microphone that stopped: the reason is shown and said", async () => {
    const media = sampleMedia();
    const { find, said } = await mount(active([sampleItem("visitor", "Hello")]), media);
    media.setVoice({ phase: "recording", startedAt: Date.now(), endsAt: Date.now() + 300_000 });
    media.setVoice({ phase: "preview", url: "blob:voice", durationMs: 7200, stoppedBy: "microphone" });
    const reason = "The recording ended because the microphone stopped.";
    expect(find(".recorder .sheet-line")!.textContent).toBe(reason);
    expect(said().some((line) => line!.includes("after 0:07") && line!.includes(reason))).toBe(true);
  });

  it.each(["minimised", "removed"])("a recording to listen to is silent once the chat is %s", async (how) => {
    const playing = playback();
    const media = sampleMedia();
    const { button, panel } = await mount(active([sampleItem("visitor", "Hello")]), media);
    media.setVoice({ phase: "preview", url: "blob:voice", durationMs: 7200, stoppedBy: "visitor" });
    button("Play: Voice message")!.click();
    expect(playing.size).toBe(1);
    if (how === "removed") panel.unmount!();
    else panel.hide();
    expect(playing.size).toBe(0);
  });

  it("the time of a recording stops counting when the chat is removed", async () => {
    const media = sampleMedia();
    const { find, panel } = await mount(active([sampleItem("visitor", "Hello")]), media);
    media.setVoice({ phase: "recording", startedAt: Date.now() - 1000, endsAt: Date.now() + 299_000 });
    const time = find(".recorder .time")!;
    expect(time.textContent).toBe("0:01 / 5:00");
    panel.unmount!();
    time.textContent = "stopped";
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(time.textContent).toBe("stopped");
  });

  it.each([
    ["the chat ends during a recording", "recording", false],
    ["the chat ends before it was sent", "preview", false],
    ["the Visitor discards it", "preview", true],
  ] as const)("%s", async (_, phase, isDiscarded) => {
    const media = sampleMedia();
    const { find, button, said } = await mount(active([sampleItem("visitor", "Hello")]), media);
    media.setVoice(
      phase === "recording"
        ? { phase, startedAt: Date.now(), endsAt: Date.now() + 300_000 }
        : { phase, url: "blob:voice", durationMs: 7200, stoppedBy: "visitor" },
    );
    if (isDiscarded) button("Discard")!.click();
    else media.setVoice({ phase: "idle" });
    const lost = "Your recording was not sent.";
    expect(find(".problem")?.textContent ?? "").toBe(isDiscarded ? "" : lost);
    expect(said().includes(lost)).toBe(!isDiscarded);
    expect(said()).not.toContain("Recording discarded");
  });

  it("a voice note: record, stop, listen, and discard or send", async () => {
    const media = sampleMedia();
    const { button, find, active: focus } = await mount(active([sampleItem("visitor", "Hello")]), media);
    button("Record a voice message")!.focus();
    button("Record a voice message")!.click();
    expect(media.calls).toEqual(["record"]);
    media.setVoice({ phase: "asking" });
    expect(find(".composer")).toBeNull();
    expect(focus()!.textContent).toBe("Cancel");
    media.setVoice({ phase: "recording", startedAt: Date.now(), endsAt: Date.now() + 300_000 });
    expect(find(".recorder")!.textContent).toContain("0:00 / 5:00");
    expect(focus()!.textContent).toBe("Stop");
    focus()!.click();
    media.setVoice({ phase: "preview", url: "blob:voice", durationMs: 7200, stoppedBy: "limit" });
    expect(find(".recorder")!.textContent).toContain("longest length");
    // Not on "Send": Enter held down on "Stop" would send it
    expect(focus()!.getAttribute("aria-label")).toBe("Play: Voice message");
    const send = vi.spyOn(media.voice, "send").mockReturnValueOnce(null);
    button("Send")!.click();
    expect(find(".sheet-problem")!.textContent).toBe("Voice notes are not available now. You can type your message.");
    expect(find(".recorder")).not.toBeNull();
    button("Send")!.click();
    expect(send).toHaveBeenCalledTimes(2);
    expect(media.calls).toEqual(["record", "stop", "send voice"]);
    expect(find(".composer")).not.toBeNull();
    media.setVoice({ phase: "refused", reason: "denied" });
    expect(find(".problem")!.textContent).toContain("The microphone is blocked.");
    expect(find("textarea")).not.toBeNull();
  });

  it("a location goes only after the Visitor has seen and confirmed it", async () => {
    let answer: PositionCallback = () => {};
    const geolocation = { getCurrentPosition: vi.fn((done: PositionCallback) => void (answer = done)) };
    const world = new World();
    const { chat } = world.tab();
    const { button, find } = await mount(chat, sampleMedia(), { geolocation });
    chat.send("Hello");
    await world.advance(1000);
    await settle();
    expect(geolocation.getCurrentPosition).not.toHaveBeenCalled();
    button("Chat menu")!.click();
    button("Location")!.click();
    answer({ coords: { latitude: 28.6129, longitude: 77.2295 } } as GeolocationPosition);
    await world.advance(1000);
    expect(find(".location-sheet")!.textContent).toContain("28.6129, 77.2295");
    expect(world.api.lead.messages).toHaveLength(1);
    const name = find(".location-sheet textarea") as HTMLTextAreaElement;
    name.value = "India Gate";
    world.api.business.isAvailable = false;
    chat.checkAvailability();
    await world.advance(1000);
    await settle();
    expect(find(".unavailable")).not.toBeNull();
    expect(find(".location-sheet")).toBeNull();
    world.api.business.isAvailable = true;
    chat.checkAvailability();
    await world.advance(1000);
    await settle();
    expect(find(".location-sheet textarea")).toBe(name);
    button("Send location")!.click();
    await world.advance(1000);
    await settle();
    expect(world.api.lead.messages[1]).toMatchObject({
      location: { latitude: 28.6129, longitude: 77.2295, name: "India Gate" },
    });
    expect(find(".location-sheet")).toBeNull();
    expect(world.api.violations).toEqual([]);
  });

  it("minimising closes what is in front, and ends nothing that was begun", async () => {
    const media = sampleMedia(
      { photo: { state: "ready", url: "blob:p", inline: "image", size: 1 } },
      { voice: { phase: "preview", url: "blob:v", durationMs: 1000, stoppedBy: "visitor" } },
    );
    const item = received({ type: "image", media: file({ id: "photo" }) });
    const { panel, button, find } = await mount(active([item]), media);
    button("View photo")!.click();
    expect(find(".viewer")).not.toBeNull();
    panel.hide();
    panel.open(false);
    await settle();
    expect(find(".viewer")).toBeNull();
    expect(media.voice.getState().phase).toBe("preview");
    panel.unmount!();
    expect(media.calls).toEqual(["destroy"]);
  });
});

it("the Visitor can type an answer when no offered date exists", async () => {
  const message = structuredClone(messages.date_picker);
  const { dates, time_zone: timeZone } = message.interactive.action;
  dates[0]!.date = "2027-02-30";
  expect(problem("VisitorMessage", message)).toBeFalsy();
  const months = calendar({ kind: "date_picker", dates, timeZone });
  expect(() => createCalendarView(months, timeZone, vi.fn())).not.toThrow();
  const question = received(ask({ kind: "date_picker", dates, timeZone }));
  const { button, find, container } = await mount(active([question]));
  expect(button("Choose a date")).toBeUndefined();
  expect(container.textContent).toContain("This message cannot be displayed.");
  expect(find("textarea")?.matches(":disabled")).toBe(false);
});

it("the Visitor cannot download a file again after it was removed", async () => {
  const world = new World();
  const page = new MediaTab(world);
  const lead = await page.start();
  const id = world.api.files.give(lead, "application/pdf", "contents");
  const { panel, container, host } = await mount(page.tab.chat, page.media);
  const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    world.api.say(lead, { type: "document", document: { id, filename: "brief.pdf" } });
    await world.advance(500);
    const download = container.querySelector<HTMLElement>('[aria-label="Download brief.pdf"]')!;
    download.click();
    await world.advance(500);
    expect(save).toHaveBeenCalledOnce();
    // The browser may still read it. Then its memory is free
    vi.advanceTimersByTime(10_000);
    expect(page.urls.size).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(page.urls.size).toBe(0);
    world.api.files.remove(id);
    download.click();
    await world.advance(500);
    expect(world.api.violations).toEqual([]);
    expect(save).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("This attachment is no longer available");
  } finally {
    vi.useRealTimers();
    save.mockRestore();
    panel.unmount?.();
    host.remove();
  }
});

it("without a preview ID the generic preview does not fetch the original", async () => {
  const world = new World();
  const page = new MediaTab(world);
  const lead = await page.start();
  const id = world.api.files.give(lead, "image/jpeg", "photo");
  const { panel, container, host } = await mount(page.tab.chat, page.media);
  inView();
  try {
    world.api.say(lead, { type: "image", image: { id } });
    await world.advance(500);
    expect(world.api.violations).toEqual([]);
    expect(container.querySelector(".picture")).toBeTruthy();
    expect(world.api.count("GET /files/:id")).toBe(0);
  } finally {
    panel.unmount?.();
    host.remove();
    vi.unstubAllGlobals();
  }
});

describe("a photo that is saved from the viewer", () => {
  const viewing = async () => {
    const world = new World();
    const page = new MediaTab(world);
    const lead = await page.start();
    const id = world.api.files.give(lead, "image/jpeg", "photo");
    const shown = await mount(page.tab.chat, page.media);
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    onTestFinished(() => {
      save.mockRestore();
      shown.panel.unmount?.();
    });
    world.api.say(lead, { type: "image", image: { id } });
    await world.advance(500);
    shown.button("View photo")!.click();
    await world.advance(500);
    const closeViewer = () => shown.find(".viewer .overlay-head button:last-child")!.click();
    return { world, page, id, save, closeViewer, ...shown };
  };

  it("is saved although the Visitor closes the viewer right after the tap", async () => {
    const { world, save, button, closeViewer } = await viewing();
    button("Download photo")!.click();
    closeViewer();
    await world.advance(1000);
    expect(save).toHaveBeenCalledOnce();
  });

  it("stays readable for the browser when the viewer closes after the save began", async () => {
    const { world, page, save, button, closeViewer } = await viewing();
    button("Download photo")!.click();
    await world.advance(500);
    const saved = (save.mock.contexts[0] as HTMLAnchorElement).href;
    closeViewer();
    expect([...page.urls.keys()]).toContain(saved);
  });

  it("says at the photo that it is gone, or that it failed, when the viewer is closed", async () => {
    const { world, id, save, button, closeViewer, container } = await viewing();
    button("Download photo")!.click();
    closeViewer();
    world.isUp = false;
    await world.advance(60_000);
    expect(container.querySelector(".log .file-problem")!.textContent).not.toBe("");
    world.isUp = true;
    button("View photo")!.click();
    await world.advance(500);
    button("Download photo")!.click();
    closeViewer();
    world.api.files.remove(id);
    await world.advance(1000);
    expect(save).not.toHaveBeenCalled();
    expect(container.querySelector(".log")!.textContent).toContain("This attachment is no longer available");
  });
});

it("the Visitor cannot save a removed photo from the open viewer", async () => {
  const world = new World();
  const page = new MediaTab(world);
  const lead = await page.start();
  const id = world.api.files.give(lead, "image/jpeg", "photo");
  const { panel, button, container } = await mount(page.tab.chat, page.media);
  const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    inView();
    world.api.say(lead, { type: "image", image: { id } });
    await world.advance(500);
    button("View photo")!.click();
    await world.advance(500);
    button("Download photo")!.click();
    await world.advance(500);
    expect(save).toHaveBeenCalledOnce();
    expect(page.urls.size).toBe(2);
    world.api.files.remove(id);
    button("Download photo")!.click();
    await world.advance(500);
    expect(save).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("This attachment is no longer available");
    expect(page.urls.size).toBe(0);
  } finally {
    panel.unmount?.();
    vi.unstubAllGlobals();
  }
});
