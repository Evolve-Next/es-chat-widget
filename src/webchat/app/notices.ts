import { h } from "../../core/dom";
import type { Conversation, ConversationState } from "../conversation";
import type { WebChatSettings } from "../settings";
import { APP_TEXT } from "../strings";
import { formatted } from "./format";

export interface Notices {
  /** Below the messages: what the Visitor has to know, or to decide. */
  element: HTMLElement;
  /** @returns whether something new is there that the Visitor should see now */
  update(state: ConversationState): boolean;
}

export interface NoticesOptions {
  settings: WebChatSettings;
  /** For business text. */
  business: Record<string, string>;
  conversation: Conversation;
  whatsapp: () => HTMLElement | null;
  /** Puts texts back into the message field. */
  restore(text: string): void;
  say(text: string): void;
}

/** How long "Checking…" stays when no answer comes. */
const CHECKING_MS = 3000;

export const createNotices = (options: NoticesOptions): Notices => {
  const { settings, conversation, say } = options;
  const element = h("div", { className: "notices" });
  /** What each notice shows now, so that one that stays keeps its element and its focus. */
  const shown = new Map<string, string>();
  const slots = new Map<string, HTMLElement>();

  /** @returns whether the notice is new or says something else than before */
  const put = (name: string, content: string | null, build: () => (HTMLElement | null)[]): boolean => {
    let slot = slots.get(name);
    if (!slot) {
      slots.set(name, (slot = h("div")));
      element.append(slot);
    }
    if (content === (shown.get(name) ?? null)) return false;
    if (content === null) shown.delete(name);
    else shown.set(name, content);
    slot.className = content === null ? "" : name;
    slot.replaceChildren(...(content === null ? [] : build().filter((node) => node !== null)));
    slot.hidden = content === null;
    return content !== null;
  };
  const paragraph = (text: string) => h("p", { text });
  const button = (className: string, text: string, onClick: () => void) => {
    const made = h("button", { className, attrs: { type: "button" }, text });
    made.addEventListener("click", onClick);
    return made;
  };

  /** Ends "Checking…" of the button that was pressed. */
  let checked: (() => void) | null = null;
  const tryAgain = () => {
    const again = button("button", APP_TEXT.tryAgain, () => {
      if (checked) return;
      again.textContent = APP_TEXT.checking;
      const timer = setTimeout(() => checked?.(), CHECKING_MS);
      checked = () => {
        clearTimeout(timer);
        checked = null;
        again.textContent = APP_TEXT.tryAgain;
      };
      conversation.checkAvailability();
    });
    return again;
  };

  type Ended = NonNullable<ConversationState["ended"]>;
  /**
   * What the Visitor can do about the end: start the next chat, go on in one that another tab has started, or only take
   * the text along, as an outdated version sends nothing.
   */
  type Way = "new" | "here" | "copy";
  const ASK = { new: APP_TEXT.endedAsk, here: APP_TEXT.endedAskHere, copy: APP_TEXT.endedCopy };
  const SEND = { new: APP_TEXT.endedSend, here: APP_TEXT.endedSendHere };
  const DONE = { new: APP_TEXT.newChat, here: APP_TEXT.endedSeen };

  const endedQuestion = ({ reason, drafts }: Ended, way: Way) => {
    const actions = () => {
      if (way === "copy") return null;
      const go = button("button primary", (drafts.length ? SEND : DONE)[way], () => conversation.confirmNewChat());
      return h("div", { className: "actions" }, drafts.length ? [keep, go] : [go]);
    };
    const keep = button("button", APP_TEXT.endedKeep, () => {
      options.restore(drafts.join("\n"));
      conversation.declineNewChat();
    });
    return [
      paragraph(APP_TEXT.ended[reason]),
      ...drafts.map((text) => h("p", { className: "draft", attrs: { dir: "auto", lang: "" } }, formatted(text))),
      drafts.length ? paragraph(ASK[way]) : null,
      actions(),
    ];
  };

  return {
    element,
    update(state) {
      const { ended, phase, isAvailable } = state;
      const isOutdated = phase === "outdated";
      const way = isOutdated ? "copy" : phase === "welcome" ? "new" : "here";
      // With nothing to take along, an outdated version has more urgent news
      const question = isOutdated && !ended?.drafts.length ? null : ended;
      let isNew = put("ended card", question && way + JSON.stringify(question), () => endedQuestion(question!, way));
      if (isNew) say(`${APP_TEXT.ended[question!.reason]} ${question!.drafts.length ? ASK[way] : ""}`);

      const wasAsked = checked !== null;
      checked?.();
      const isUnavailable = !isAvailable && !isOutdated;
      const appeared = put("unavailable card", isUnavailable ? "yes" : null, () => [
        h("p", { attrs: options.business }, formatted(settings.unavailableMessage)),
        tryAgain(),
        options.whatsapp(),
      ]);
      if (appeared || (isUnavailable && wasAsked)) say(settings.unavailableMessage);
      isNew ||= appeared;

      if (put("outdated card", isOutdated ? "yes" : null, () => [paragraph(APP_TEXT.outdated), options.whatsapp()])) {
        isNew = true;
        say(APP_TEXT.outdated);
      }

      // Before there is anything to lose there is nothing to warn about
      const isAtRisk = state.isMemoryOnly && (phase !== "welcome" || state.items.length > 0);
      for (const [name, isTrue, text] of [
        ["memory-only warning", isAtRisk, APP_TEXT.memoryOnly],
        ["incomplete warning", state.isResetIncomplete, APP_TEXT.resetIncomplete],
      ] as const) {
        if (put(name, isTrue ? "yes" : null, () => [paragraph(text)])) say(text);
      }
      return isNew;
    },
  };
};
