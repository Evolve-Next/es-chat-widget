/**
 * Keeps Web chat and the WhatsApp widget from covering each other. That widget is a separate script that must not
 * change, so Web chat does the moving: it reads the other widget's public `.es-*` classes (ADR 0001) and stays above
 * its launcher and nudge, or steps aside while its chat box is open.
 */

/** Same numbers as `loader.scss` and `app.scss`. */
const EDGE = 20;
const LAUNCHER_SIZE = 60;
const PANEL_WIDTH = 380;
const GAP = 16;

export interface Placement {
  /** Pixels to move up from the normal place. */
  raise: number;
  /** The WhatsApp chat box is open in the space that Web chat needs. */
  blocked: boolean;
}

const span = (side: "left" | "right", width: number, edge = EDGE): [number, number] =>
  side === "left" ? [edge, edge + width] : [window.innerWidth - edge - width, window.innerWidth - edge];

const meet = (a: [number, number], b: [number, number]) => a[0] < b[1] && b[0] < a[1];

const findWidget = (doc: Document) => doc.querySelector<HTMLElement>(".es-chat-container:not(.es-inline)");

export const readPlacement = (side: "left" | "right", panelOpen: boolean, doc: Document = document): Placement => {
  const widget = findWidget(doc);
  if (!widget) return { raise: 0, blocked: false };

  const theirSide = widget.classList.contains("es-left") ? "left" : "right";
  const panel = span(side, Math.min(PANEL_WIDTH, window.innerWidth - 2 * EDGE));
  if (widget.querySelector(".es-chat-box.es-show") && meet(panel, span(theirSide, widget.offsetWidth))) {
    return { raise: 0, blocked: true };
  }

  const ours = panelOpen ? panel : span(side, LAUNCHER_SIZE);
  let top = 0;
  const avoid = (element: HTMLElement | null, bottom: number) => {
    // offsetWidth and offsetHeight ignore the scale of a running animation
    if (!element?.offsetHeight || !meet(ours, span(theirSide, element.offsetWidth))) return;
    top = Math.max(top, bottom + element.offsetHeight);
  };
  avoid(
    widget.querySelector<HTMLElement>(".es-chat-iconButton"),
    window.innerHeight - widget.getBoundingClientRect().bottom,
  );
  const nudge = widget.querySelector<HTMLElement>(".es-notification-bubble");
  if (nudge) avoid(nudge, parseFloat(getComputedStyle(nudge).bottom) || 0);

  return { raise: top ? Math.max(0, Math.round(top + GAP - EDGE)) : 0, blocked: false };
};

/** Calls `onChange` whenever the WhatsApp widget may have appeared, moved, opened, closed or gone. */
export const watchPlacement = (onChange: () => void, doc: Document = document) => {
  let widget: HTMLElement | null = null;
  const inside = new MutationObserver(onChange);
  const attach = () => {
    // Both observers only look at direct children: a busy page costs nothing
    around.disconnect();
    around.observe(doc.documentElement, { childList: true });
    if (doc.body) around.observe(doc.body, { childList: true });
    const found = findWidget(doc);
    if (found === widget) return;
    inside.disconnect();
    widget = found;
    if (widget) inside.observe(widget, { attributes: true, attributeFilter: ["class", "style"], subtree: true });
    onChange();
  };
  const around = new MutationObserver(attach);
  attach();
  window.addEventListener("resize", onChange);
};
