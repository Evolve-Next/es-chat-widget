import { h } from "../../core/dom";
import { CLOSE_PATH } from "../icons";
import { APP_TEXT } from "../strings";
import { activeIn, iconButton, trapTab } from "./ui";

export interface OverlayContent {
  /** Next to the button that closes it. */
  action: HTMLElement;
  body: Node[];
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
 * Full-screen photo viewer in front of the chat. Escape closes it and not the chat, Tab stays inside, and focus goes
 * back to where it came from.
 */
export const createOverlay = (options: {
  /** Speaks up inside it. */
  region: HTMLElement;
  /** What it covers, out of reach as long as it is open. */
  behind: () => HTMLElement;
  /** The opener is gone, or cannot have focus. */
  focusHome: () => void;
  onClosed: () => void;
}): Overlay => {
  const title = h("h2", { attrs: { id: "viewer-title" }, text: APP_TEXT.image });
  const closer = iconButton("icon-button", APP_TEXT.closeOverlay, CLOSE_PATH, () => close());
  const head = h("div", { className: "overlay-head" });
  const body = h("div", { className: "overlay-body" });
  const box = h(
    "div",
    {
      className: "overlay-box",
      attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "viewer-title" },
    },
    [head, body, options.region],
  );
  const element = h("div", { className: "viewer" }, [box]);
  element.hidden = true;
  let opener: HTMLElement | null = null;
  let onClose: (() => void) | undefined;

  const cover = (isOpen: boolean) => {
    element.hidden = !isOpen;
    // Or it would be said again when this opens the next time
    options.region.replaceChildren();
    options.behind().toggleAttribute("inert", isOpen);
  };
  const close = () => {
    if (element.hidden) return;
    const active = activeIn(element);
    const hadFocus = active !== null && element.contains(active);
    cover(false);
    body.replaceChildren();
    head.replaceChildren();
    const after = onClose;
    onClose = undefined;
    after?.();
    options.onClosed();
    if (!hadFocus) return;
    opener?.focus({ preventScroll: true });
    if (!opener || activeIn(element) !== opener) options.focusHome();
  };

  return {
    element,
    get isOpen() {
      return !element.hidden;
    },
    open(content, from) {
      close();
      opener = from;
      onClose = content.onClose;
      head.replaceChildren(title, content.action, closer);
      body.replaceChildren(...content.body);
      cover(true);
      closer.focus();
    },
    close,
    handleKey(event) {
      if (element.hidden) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "Tab") {
        trapTab(box, "button, a[href]", event);
      }
      return true;
    },
  };
};
