import { h, icon } from "../../core/dom";
import { MENU_PATH } from "../icons";
import { APP_TEXT } from "../strings";

export interface Menu {
  /** The button and its menu. */
  element: HTMLElement;
  button: HTMLElement;
  /** Whether there is anything in it: an item can be `hidden`. */
  hasItems(): boolean;
  close(): void;
  /** @returns true when the menu used the key */
  handleKey(event: KeyboardEvent): boolean;
}

/** The header's menu: a button that opens a list of links and actions, by mouse or by keyboard (ARIA menu button pattern). */
export const createMenu = (
  items: HTMLElement[],
  { id, label, path } = { id: "menu", label: APP_TEXT.menu, path: MENU_PATH },
): Menu => {
  const list = h("div", { className: "menu", attrs: { id, role: "menu", "aria-label": label } }, items);
  list.classList.toggle(
    "with-icons",
    items.some((item) => item.querySelector("svg")),
  );
  list.hidden = true;
  const button = h(
    "button",
    {
      className: "icon-button",
      attrs: {
        type: "button",
        "aria-label": label,
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        "aria-controls": id,
      },
    },
    [icon(path, "0 0 24 24", "currentColor")],
  );
  const visible = () => items.filter((item) => !item.hidden);
  for (const item of items) {
    if (!item.role) item.setAttribute("role", "menuitem");
    item.tabIndex = -1;
  }

  const set = (open: boolean) => {
    list.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  const focusItem = (index: number) => {
    const shown = visible();
    shown[(index + shown.length) % shown.length]?.focus();
  };

  button.addEventListener("click", () => {
    set(list.hidden === true);
    if (!list.hidden) focusItem(0);
  });
  list.addEventListener("click", () => {
    // Unless the item has moved focus on, to its question
    const hasFocus = list.contains((list.getRootNode() as ShadowRoot).activeElement);
    set(false);
    if (hasFocus) button.focus();
  });

  return {
    element: h("div", { className: "menu-anchor" }, [button, list]),
    button,
    hasItems: () => visible().length > 0,
    close: () => set(false),
    handleKey(event) {
      const target = event.composedPath()[0];
      if (list.hidden) {
        if (target !== button || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return false;
        event.preventDefault();
        set(true);
        focusItem(event.key === "ArrowDown" ? 0 : -1);
        return true;
      }
      const current = visible().indexOf(target as HTMLElement);
      const next = {
        ArrowDown: current + 1,
        // From the button itself (-1), up goes to the last item
        ArrowUp: current < 0 ? -1 : current - 1,
        Home: 0,
        End: -1,
      }[event.key];
      if (next !== undefined) {
        event.preventDefault();
        focusItem(next);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        set(false);
        button.focus();
        return true;
      }
      if (event.key === " " && current >= 0) {
        // Links only react to Enter
        event.preventDefault();
        visible()[current]?.click();
        return true;
      }
      if (event.key === "Tab") {
        // Tab leaves the menu, as if it had been closed first
        set(false);
        button.focus();
      }
      return false;
    },
  };
};
