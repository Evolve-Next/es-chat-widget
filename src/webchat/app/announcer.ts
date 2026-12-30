import { h } from "../../core/dom";

export interface Announcer {
  /** Has to be on the page before it says something. */
  element: HTMLElement;
  /** Reads `text` out when the screen reader has a moment. */
  say(text: string): void;
}

/** Long enough to be read, and gone before somebody finds the text a second time by browsing. */
const CLEAR_MS = 5000;

/**
 * The one place from which the chat speaks up by itself. The message list is no live region: it would read out a whole
 * history, and a message again each time its status changes.
 */
export const createAnnouncer = (): Announcer => {
  const element = h("div", { className: "sr-only", attrs: { "aria-live": "polite" } });
  return {
    element,
    say(text) {
      const line = h("p", { text, attrs: { dir: "auto" } });
      element.append(line);
      setTimeout(() => line.remove(), CLEAR_MS);
    },
  };
};
