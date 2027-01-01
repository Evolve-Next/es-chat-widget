import { h } from "../../core/dom";
import type { Actions } from "../actions";
import { REACTION_FAILED_TEXT } from "../actions";
import type { ChatItem } from "../conversation";
import { APP_TEXT } from "../strings";
import { activeIn, button } from "./ui";

/** Those that WhatsApp offers first. */
const EMOJI: [string, string][] = [
  ["👍", "Thumbs up"],
  ["❤️", "Heart"],
  ["😂", "Laughing"],
  ["😮", "Surprised"],
  ["😢", "Sad"],
  ["🙏", "Thank you"],
];

/** The Visitor's reaction to one message. */
export interface ReactionControl {
  /** Goes beside the message, and the choice of emoji below it. */
  button: HTMLElement;
  update(item: ChatItem): void;
}

export interface Reactions {
  control(): ReactionControl;
  /** What the message shows for the Visitor, also when it is still on its way. */
  marks(item: ChatItem): { mine: string | null; problem: string | null };
  /** A click somewhere in the chat. */
  clicked(event: Event): void;
  close(): void;
  /** @returns true when the choice of emoji used the key */
  handleKey(event: KeyboardEvent): boolean;
}

export const createReactions = (options: {
  actions: Pick<Actions, "canReact" | "react" | "reaction" | "reactionNotice">;
  say(text: string): void;
}): Reactions => {
  const { actions, say } = options;
  /** The message that the choice is open for. */
  let target: { item: ChatItem; opener: HTMLElement } | null = null;

  let tapped: Element | null = null;
  const close = () => {
    tapped?.classList.remove("asked");
    tapped = null;
    if (!target) return;
    const { opener } = target;
    const hadFocus = picker.contains(activeIn(picker));
    target = null;
    opener.setAttribute("aria-expanded", "false");
    if (hadFocus) opener.focus({ preventScroll: true });
    picker.remove();
  };
  const choose = (emoji: string) => {
    const { item } = target ?? {};
    if (!item?.id) return;
    const isRemoval = actions.reaction(item) === emoji;
    if (actions.react(item.id, emoji)) say(isRemoval ? APP_TEXT.reactionRemoved : APP_TEXT.reacted(emoji));
    close();
  };
  const choices = EMOJI.map(([emoji, name]) => {
    const element = button("emoji", "", () => choose(emoji));
    element.append(
      h("span", { attrs: { "aria-hidden": "true" }, text: emoji }),
      h("span", { className: "sr-only", text: name }),
    );
    return { emoji, element };
  });
  const picker = h("div", { className: "emoji-line" }, [
    h(
      "div",
      { className: "emojis", attrs: { role: "group", "aria-label": APP_TEXT.react } },
      choices.map(({ element }) => element),
    ),
  ]);
  const drawPicker = () => {
    const mine = target && actions.reaction(target.item);
    for (const { emoji, element } of choices) element.setAttribute("aria-pressed", String(emoji === mine));
  };

  return {
    control() {
      let item: ChatItem | null = null;
      // There can be thousands, so the style sheet draws the face
      const opener = button("react", "", () => {
        const isOpenHere = target?.opener === opener;
        close();
        if (isOpenHere || !item) return;
        target = { item, opener };
        opener.setAttribute("aria-expanded", "true");
        drawPicker();
        opener.after(picker);
        picker.scrollIntoView({ block: "nearest" });
        (choices.find(({ element }) => element.getAttribute("aria-pressed") === "true") ?? choices[0]!).element.focus({
          preventScroll: true,
        });
      });
      opener.setAttribute("aria-label", APP_TEXT.react);
      opener.setAttribute("aria-expanded", "false");
      return {
        button: opener,
        update(next) {
          item = next;
          const isPossible = actions.canReact(next);
          if (opener.hidden === isPossible) opener.hidden = !isPossible;
          if (target?.opener !== opener) return;
          target.item = next;
          if (isPossible) drawPicker();
          else close();
        },
      };
    },
    marks: (item) => ({
      mine: actions.reaction(item),
      problem: actions.reactionNotice(item) ? REACTION_FAILED_TEXT : null,
    }),
    clicked(event) {
      const path = event.composedPath();
      if (target && (path.includes(picker) || path.includes(target.opener))) return;
      const hit = path[0];
      const row =
        hit instanceof Element &&
        !hit.closest("button,a,input,audio,video,.player") &&
        !window.getSelection()?.toString()
          ? hit.closest(".message")
          : null;
      const show = row && tapped !== row;
      close();
      if (show) {
        tapped = row;
        row.classList.add("asked");
      }
    },
    close,
    handleKey(event) {
      // The message may have left the screen with it
      if (!target?.opener.isConnected) target = null;
      if (!target) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return true;
      }
      const at = choices.findIndex(({ element }) => element === event.composedPath()[0]);
      if (at < 0 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return false;
      event.preventDefault();
      const isForward = (event.key === "ArrowRight") !== (getComputedStyle(picker).direction === "rtl");
      choices[(at + (isForward ? 1 : -1) + choices.length) % choices.length]!.element.focus();
      return true;
    },
  };
};
