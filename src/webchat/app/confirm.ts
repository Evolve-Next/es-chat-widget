import { h } from "../../core/dom";
import { APP_TEXT } from "../strings";
import { button } from "./ui";

export interface Confirm {
  element: HTMLElement;
  readonly isOpen: boolean;
  open(): void;
  /** Back to the chat without an answer. */
  close(): void;
  /** @returns true when the question used the key */
  handleKey(event: KeyboardEvent): boolean;
}

/** Asks before a chat is given up. Covers the chat until there is an answer. */
export const createConfirm = (options: {
  /** Speaks up inside the question. */
  region: HTMLElement;
  /** What the question covers. */
  behind: () => HTMLElement[];
  onConfirm(): void;
  onCancel(): void;
}): Confirm => {
  const set = (open: boolean) => {
    element.hidden = !open;
    options.region.replaceChildren();
    for (const part of options.behind()) part.toggleAttribute("inert", open);
  };
  const cancel = button("button", APP_TEXT.cancel, () => {
    set(false);
    options.onCancel();
  });
  const confirm = button("button primary", APP_TEXT.newChat, () => {
    set(false);
    options.onConfirm();
  });
  const box = h(
    "div",
    {
      className: "card",
      attrs: {
        role: "alertdialog",
        // English throughout, also on a page that reads from right to left
        dir: "ltr",
        "aria-modal": "true",
        "aria-labelledby": "confirm-title",
        "aria-describedby": "confirm-text",
      },
    },
    [
      h("h2", { attrs: { id: "confirm-title" }, text: APP_TEXT.resetTitle }),
      h("p", { attrs: { id: "confirm-text" }, text: APP_TEXT.resetText }),
      h("div", { className: "actions" }, [cancel, confirm]),
      options.region,
    ],
  );
  const element = h("div", { className: "confirm" }, [box]);
  element.hidden = true;

  return {
    element,
    get isOpen() {
      return !element.hidden;
    },
    open() {
      set(true);
      // Not the answer that gives something up
      cancel.focus();
    },
    close: () => set(false),
    handleKey(event) {
      if (element.hidden) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        cancel.click();
      } else if (event.key === "Tab") {
        event.preventDefault();
        (event.composedPath()[0] === cancel ? confirm : cancel).focus();
      }
      return true;
    },
  };
};
