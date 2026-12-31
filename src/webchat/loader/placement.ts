/**
 * Keeps Web chat and the WhatsApp widget from covering each other. That widget is a separate script that must not
 * change, so Web chat does the moving: it reads the other widget's public `.es-*` classes (ADR 0001) and stays above
 * its launcher and nudge, or steps aside while its chat box is open.
 */
import { watchPage } from "./page";

/** Same numbers as `loader.scss` and `app.scss`. */
const WHATSAPP_EDGE = 20;
const LAUNCHER_WIDTH = 150;
const LAUNCHER_HEIGHT = 60;
const PANEL_WIDTH = 460;
const GAP = 16;

export interface Placement {
  /** Pixels to move up from the bottom edge of the screen. */
  raise: number;
  /** The WhatsApp chat box is open in the space that Web chat needs. */
  blocked: boolean;
}

const span = (side: "left" | "right", width: number, edge = WHATSAPP_EDGE): [number, number] =>
  side === "left" ? [edge, edge + width] : [window.innerWidth - edge - width, window.innerWidth - edge];

const meet = (a: [number, number], b: [number, number]) => a[0] < b[1] && b[0] < a[1];

const findWidget = (doc: Document) => doc.querySelector<HTMLElement>(".es-chat-container:not(.es-inline)");

export const readPlacement = (side: "left" | "right", panelOpen: boolean, doc: Document = document): Placement => {
  const widget = findWidget(doc);
  if (!widget) return { raise: 0, blocked: false };

  const theirSide = widget.classList.contains("es-left") ? "left" : "right";
  const panel = span(side, Math.min(PANEL_WIDTH, window.innerWidth), 0);
  if (widget.querySelector(".es-chat-box.es-show") && meet(panel, span(theirSide, widget.offsetWidth))) {
    return { raise: 0, blocked: true };
  }
  if (panelOpen) return { raise: 0, blocked: false };

  const ours = span(side, LAUNCHER_WIDTH, 0);
  let top = 0;
  const avoid = (element: HTMLElement | null, bottom: number) => {
    // offsetWidth and offsetHeight ignore the scale of a running animation
    const height = element?.offsetHeight;
    if (!height || !meet(ours, span(theirSide, element.offsetWidth))) return;
    const oursBottom = top ? top + GAP : 0;
    if (bottom < oursBottom + LAUNCHER_HEIGHT && bottom + height > oursBottom) top = Math.max(top, bottom + height);
  };
  avoid(
    widget.querySelector<HTMLElement>(".es-chat-iconButton"),
    window.innerHeight - widget.getBoundingClientRect().bottom,
  );
  const nudge = widget.querySelector<HTMLElement>(".es-notification-bubble");
  if (nudge) avoid(nudge, parseFloat(getComputedStyle(nudge).bottom) || 0);

  return { raise: top ? Math.round(top + GAP) : 0, blocked: false };
};

/** Calls `onChange` whenever the WhatsApp widget may have appeared, moved, opened, closed or gone. */
export const watchPlacement = (onChange: () => void, doc: Document = document) => {
  let widget: HTMLElement | null = null;
  const inside = new MutationObserver(onChange);
  const attach = () => {
    const found = findWidget(doc);
    if (found === widget) return;
    inside.disconnect();
    widget = found;
    if (widget) inside.observe(widget, { attributes: true, attributeFilter: ["class", "style"], subtree: true });
    onChange();
  };
  const stop = watchPage(attach, doc);
  attach();
  window.addEventListener("resize", onChange);
  return () => {
    stop();
    inside.disconnect();
    window.removeEventListener("resize", onChange);
  };
};
