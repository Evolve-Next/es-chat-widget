/** Small pieces that the screens of files and actions share. */
import { h, icon } from "../../core/dom";
import { APP_TEXT } from "../strings";

export const glyph = (path: string) => icon(path, "0 0 24 24", "currentColor");

export const button = (className: string, text: string, onClick: () => void) => {
  const element = h("button", { className, attrs: { type: "button" }, text });
  element.addEventListener("click", onClick);
  return element;
};

export const iconButton = (className: string, label: string, path: string, onClick: () => void) => {
  const element = h("button", { className, attrs: { type: "button", "aria-label": label } }, [glyph(path)]);
  element.addEventListener("click", onClick);
  return element;
};

/** The same button with another meaning, such as "Pause" after "Play". */
export const relabel = (element: HTMLElement, label: string, path: string) => {
  if (element.getAttribute("aria-label") === label) return;
  element.setAttribute("aria-label", label);
  element.replaceChildren(glyph(path));
};

export const NEW_TAB = { target: "_blank", rel: "noopener noreferrer" } as const;

export const newTabNote = () => h("span", { className: "sr-only", text: ` (${APP_TEXT.newTab})` });

/** `245760` is `240 KB`. */
export const sizeText = (bytes: number): string => {
  const kilobytes = bytes / 1024;
  if (kilobytes < 1) return `${bytes} bytes`;
  return kilobytes < 1000 ? `${Math.round(kilobytes)} KB` : `${(kilobytes / 1024).toFixed(1)} MB`;
};

/** `75` is `1:15`. */
export const timeText = (seconds: number): string => {
  const whole = Math.max(Math.floor(seconds), 0);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** A moment that is still to come: only the time for today, else with the day. */
export const momentText = (time: number): string => {
  const date = new Date(time);
  const isToday = date.toDateString() === new Date().toDateString();
  const day: Intl.DateTimeFormatOptions = isToday ? {} : { day: "numeric", month: "short" };
  return date.toLocaleString("en", { ...day, hour: "numeric", minute: "2-digit" });
};

export const activeIn = (element: Element) => (element.getRootNode() as Partial<ShadowRoot>).activeElement ?? null;

/** Keeps Tab cycling inside `root` over matching focusable elements. */
export const trapTab = (root: HTMLElement, selector: string, event: KeyboardEvent, wrapRoot = false) => {
  const stops = [...root.querySelectorAll<HTMLElement>(selector)].filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length > 0,
  );
  const active = activeIn(root);
  const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
  if (wrapRoot) {
    if (active !== edge && (active !== root || !event.shiftKey)) return;
  } else if (active !== edge && active !== null && root.contains(active)) return;
  event.preventDefault();
  (event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
};

/** Has the browser save a file: never opens it. */
export const save = (url: string, name: string) => h("a", { attrs: { href: url, download: name } }).click();
