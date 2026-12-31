import { h } from "../../core/dom";

export interface Announcer {
  /**
   * Makes the live region of one dialog, which has to be on the page before it says something. Of the dialog that is
   * further in front first.
   */
  region(): HTMLElement;
  /** Reads `text` out when the screen reader has a moment. A chat that nobody has open says nothing. */
  say(text: string): void;
  /** Forgets what was said, so that nothing is said again when the regions come back. */
  clear(): void;
}

/** Long enough to be read, and gone before somebody finds the text a second time by browsing. */
const CLEAR_MS = 5000;

/**
 * The one place from which the chat speaks up by itself. The message list is no live region: it would read out a whole
 * history, and a message again each time its status changes.
 *
 * Each dialog has a region of its own, as a screen reader may hear nothing from outside of a modal one. Only the region
 * in front gets the text, or it would be heard twice.
 */
export const createAnnouncer = (): Announcer => {
  const regions: HTMLElement[] = [];
  let clearing: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(clearing);
    for (const region of regions) region.replaceChildren();
  };
  return {
    region() {
      const region = h("div", { className: "sr-only", attrs: { "aria-live": "polite" } });
      regions.push(region);
      return region;
    },
    say(text) {
      const front = regions.find((region) => !region.closest("[hidden]"));
      if (!front) return;
      front.append(h("p", { text, attrs: { dir: "auto" } }));
      // All together, once it is quiet: each change costs the browser a look at the whole chat
      clearTimeout(clearing);
      clearing = setTimeout(clear, CLEAR_MS);
    },
    clear,
  };
};
