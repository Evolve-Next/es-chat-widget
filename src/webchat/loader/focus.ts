/** Inside an iframe the page around it may have focus: moving focus here would take it away. */
export const mayMoveFocus = () => window.parent === window || document.hasFocus();

const isOnNothing = (active: Element | null) =>
  !active || active === document.body || active === document.documentElement;

/**
 * Notes where focus is now, for a step that takes a while.
 *
 * @returns a check whether focus may move into the chat: it is still there or on nothing, so the Visitor has not gone on
 */
export const noteFocus = (): (() => boolean) => {
  const before = document.activeElement;
  return () => {
    const now = document.activeElement;
    return mayMoveFocus() && (now === before || isOnNothing(now));
  };
};

/**
 * Follows focus inside the chat.
 *
 * @returns a function that gives focus back after the page took the chat out and it was put back, unless something else
 *   has focus by then
 */
export const followFocus = (host: HTMLElement): (() => void) => {
  const shadow = host.shadowRoot!;
  let last: Element | null = null;
  shadow.addEventListener("focusin", () => (last = shadow.activeElement));
  // Some browsers send this while the page takes the chat out: only believe it if the chat is still there afterwards
  shadow.addEventListener("focusout", () => {
    setTimeout(() => {
      if (host.isConnected) last = shadow.activeElement;
    });
  });
  return () => {
    if (last instanceof HTMLElement && mayMoveFocus() && isOnNothing(document.activeElement))
      last.focus({ preventScroll: true });
  };
};
