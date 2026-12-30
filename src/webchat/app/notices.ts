import { h } from "../../core/dom";
import type { Conversation, ConversationState } from "../conversation";
import type { WebChatSettings } from "../settings";
import { APP_TEXT } from "../strings";
import { formatted } from "./format";
import type { Status } from "./status";

export interface Notices {
  /** Below the messages: what the Visitor has to know, or to decide. */
  element: HTMLElement;
  /** @returns whether something new is there that the Visitor should see now */
  update(state: ConversationState, status: Status | null): boolean;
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
      slot.hidden = true;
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

  const quote = (drafts: string[]) =>
    drafts.map((text) => h("p", { className: "draft", attrs: { dir: "auto", lang: "" } }, formatted(text)));

  /** @param isNextHere another tab has started the next chat already, and this one shows it */
  const endedQuestion = ({ reason, drafts }: NonNullable<ConversationState["ended"]>, isNextHere: boolean) => {
    const goOn = (text: string) => button("button primary", text, () => conversation.confirmNewChat());
    if (!drafts.length) {
      const seen = goOn(isNextHere ? APP_TEXT.endedSeen : APP_TEXT.newChat);
      return [paragraph(APP_TEXT.ended[reason]), h("div", { className: "actions" }, [seen])];
    }
    const keep = button("button", APP_TEXT.endedKeep, () => {
      options.restore(drafts.join("\n"));
      conversation.declineNewChat();
    });
    const send = goOn(isNextHere ? APP_TEXT.endedSendHere : APP_TEXT.endedSend);
    return [
      paragraph(APP_TEXT.ended[reason]),
      ...quote(drafts),
      paragraph(isNextHere ? APP_TEXT.endedAskHere : APP_TEXT.endedAsk),
      h("div", { className: "actions" }, [keep, send]),
    ];
  };

  return {
    element,
    update(state, status) {
      const { phase, ended } = state;
      const drafts = ended?.drafts ?? [];
      // A text that nobody sent stays on the screen, whatever else is wrong
      const isOutdated = status === "outdated" || (phase === "outdated" && drafts.length > 0);
      const question = phase !== "outdated" && (status === "ended" || drafts.length) ? ended : null;
      const isNextHere = phase !== "welcome";
      let isNew = put("ended card", question && JSON.stringify([question, isNextHere]), () =>
        endedQuestion(question!, isNextHere),
      );
      if (isNew) {
        const ask = isNextHere ? APP_TEXT.endedAskHere : APP_TEXT.endedAsk;
        say(`${APP_TEXT.ended[question!.reason]} ${drafts.length ? ask : ""}`);
      }

      const wasAsked = checked !== null;
      checked?.();
      const isUnavailable = status === "unavailable";
      const appeared = put("unavailable card", isUnavailable ? "yes" : null, () => [
        h("p", { attrs: options.business }, formatted(settings.unavailableMessage)),
        tryAgain(),
        options.whatsapp(),
      ]);
      if (appeared || (isUnavailable && wasAsked)) say(settings.unavailableMessage);
      isNew ||= appeared;

      const copy = drafts.length ? APP_TEXT.endedCopy : null;
      const update = () => [
        paragraph(APP_TEXT.outdated),
        ...quote(drafts),
        copy ? paragraph(copy) : null,
        options.whatsapp(),
      ];
      if (put("outdated card", isOutdated ? JSON.stringify(drafts) : null, update)) {
        isNew = true;
        say(`${APP_TEXT.outdated} ${copy ?? ""}`);
      }

      // Before there is anything to lose there is nothing to warn about
      const isAtRisk = state.isMemoryOnly && (phase !== "welcome" || state.items.length > 0);
      for (const [name, isTrue, text] of [
        ["memory-only warning", isAtRisk, APP_TEXT.memoryOnly],
        ["incomplete warning", state.isResetIncomplete, APP_TEXT.resetIncomplete],
      ] as const) {
        if (put(name, isTrue ? "yes" : null, () => [paragraph(text)])) say(text);
      }
      element.hidden = !shown.size;
      return isNew;
    },
  };
};
