import { h } from "../../core/dom";
import { CLOSE_PATH } from "../icons";
import { APP_TEXT } from "../strings";
import { activeIn, iconButton } from "./ui";

export interface OverlayContent {
  title: string;
  /** Next to the button that closes it. */
  actions?: HTMLElement[];
  body: Node[];
  /** Gets focus first. The button that closes it, if there is none. */
  focus?: HTMLElement | null;
  /** @returns true when it used the key */
  handleKey?: (event: KeyboardEvent) => boolean;
  onClose?: () => void;
}

export interface Overlay {
  element: HTMLElement;
  readonly isOpen: boolean;
  /** @param opener gets focus back */
  open(content: OverlayContent, opener: HTMLElement): void;
  close(): void;
  /** @returns true when it used the key */
  handleKey(event: KeyboardEvent): boolean;
}

/**
 * Something in front of the chat that is dealt with first: a picture, a list or a calendar. Escape closes it and not the
 * chat, Tab stays inside, and focus goes back to where it came from.
 */
export const createOverlay = (options: {
  className: string;
  /** Speaks up inside it. */
  region: HTMLElement;
  /** What it covers, out of reach as long as it is open. */
  behind: () => HTMLElement[];
  /** The opener is gone, or cannot have focus. */
  focusHome: () => void;
  onClosed: () => void;
}): Overlay => {
  const title = h("h2", { attrs: { id: `${options.className}-title`, dir: "auto" } });
  const closer = iconButton("icon-button", APP_TEXT.closeOverlay, CLOSE_PATH, () => close());
  const head = h("div", { className: "overlay-head" });
  const body = h("div", { className: "overlay-body" });
  const box = h(
    "div",
    {
      className: "overlay-box",
      attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": `${options.className}-title` },
    },
    [head, body, options.region],
  );
  const element = h("div", { className: options.className }, [box]);
  element.hidden = true;
  let opener: HTMLElement | null = null;
  let shown: OverlayContent | null = null;

  const cover = (isOpen: boolean) => {
    element.hidden = !isOpen;
    // Or it would be said again when this opens the next time
    options.region.replaceChildren();
    for (const part of options.behind()) part.toggleAttribute("inert", isOpen);
  };
  const close = () => {
    if (element.hidden) return;
    const active = activeIn(element);
    const hadFocus = active !== null && element.contains(active);
    cover(false);
    body.replaceChildren();
    head.replaceChildren();
    const { onClose } = shown ?? {};
    shown = null;
    onClose?.();
    options.onClosed();
    if (!hadFocus) return;
    opener?.focus({ preventScroll: true });
    if (!opener || activeIn(element) !== opener) options.focusHome();
  };
  // Beside the box is the way out too
  element.addEventListener("click", (event) => {
    if (event.target === element) close();
  });

  return {
    element,
    get isOpen() {
      return !element.hidden;
    },
    open(content, from) {
      close();
      opener = from;
      shown = content;
      title.textContent = content.title;
      head.replaceChildren(title, ...(content.actions ?? []), closer);
      body.replaceChildren(...content.body);
      cover(true);
      (content.focus ?? closer).focus();
    },
    close,
    handleKey(event) {
      if (element.hidden) return false;
      if (shown?.handleKey?.(event)) return true;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "Tab") {
        const stops = [...box.querySelectorAll<HTMLElement>("button, a[href]")].filter(
          (stop) => stop.tabIndex >= 0 && stop.getClientRects().length > 0,
        );
        const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
        const active = activeIn(element);
        if (active !== edge && active !== null && box.contains(active)) return true;
        event.preventDefault();
        (event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
      }
      return true;
    },
  };
};
