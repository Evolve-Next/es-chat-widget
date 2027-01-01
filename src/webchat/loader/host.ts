/**
 * The element Web chat lives in, at the end of `<body>` (see `page.ts`). Everything visible is in its shadow root.
 */

/** One above the WhatsApp widget (2147483000). */
const Z_INDEX = "2147483001";

/** Inline and `!important`, which no page stylesheet can beat. `all` leaves out `direction` and `unicode-bidi`. */
const HOST_STYLE: Record<string, string> = {
  all: "initial",
  display: "block",
  position: "fixed",
  bottom: "0",
  left: "0",
  width: "0",
  height: "0",
  "z-index": Z_INDEX,
  direction: "ltr",
  "unicode-bidi": "isolate",
};

export interface Host {
  element: HTMLElement;
  addStyles(css: string): void;
}

/**
 * Adds a stylesheet via `adoptedStyleSheets` (so a strict Content-Security-Policy allows it), falling back to a
 * `<style>` inside `fallback` where that is missing. Appends to and filters the existing list rather than replacing it.
 */
export const addStyles = (
  target: Document | ShadowRoot,
  css: string,
  fallback: ParentNode = target,
  doc: Document = document,
): (() => void) => {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
    return () => {
      target.adoptedStyleSheets = target.adoptedStyleSheets.filter((item) => item !== sheet);
    };
  } catch {
    const style = doc.createElement("style");
    style.textContent = css;
    fallback.append(style);
    return () => style.remove();
  }
};

export const createHost = (content: HTMLElement, doc: Document = document): Host => {
  const element = doc.createElement("es-webchat");
  for (const [name, value] of Object.entries(HOST_STYLE)) element.style.setProperty(name, value, "important");
  // Text spacing must stay adjustable for the reader (WCAG 1.4.12); `.frame` resets what the page would pass on
  for (const name of ["letter-spacing", "word-spacing", "line-height"]) element.style.removeProperty(name);
  const shadow = element.attachShadow({ mode: "open" });
  shadow.append(content);

  // Text and clipboard events cross a shadow root. The page has no business with what a Visitor types here.
  for (const type of ["beforeinput", "input", "cut", "copy", "paste", "focusin", "focusout"]) {
    shadow.addEventListener(type, (event) => event.stopPropagation());
  }

  return {
    element,
    addStyles(css) {
      addStyles(shadow, css, shadow, doc);
    },
  };
};

/**
 * Keeps the page's keyboard shortcuts quiet while someone types in the chat: takes each key event from inside `element`
 * before the page sees it and hands it to `onKey`. The key itself still works. Listens on `window` in the capture phase,
 * so only a listener that the page put on `window`, for capture, before this script ran still gets it.
 */
export const guardKeys = (element: HTMLElement, onKey: (event: KeyboardEvent) => void) => {
  const guard = (event: KeyboardEvent) => {
    if (!event.composedPath().includes(element)) return;
    event.stopImmediatePropagation();
    if (event.type === "keydown") onKey(event);
  };
  const keys = ["keydown", "keypress", "keyup"] as const;
  for (const type of keys) window.addEventListener(type, guard, true);
  return () => {
    for (const type of keys) window.removeEventListener(type, guard, true);
  };
};
