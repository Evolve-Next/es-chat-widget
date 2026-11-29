const SVG_NS = "http://www.w3.org/2000/svg";

interface ElementProps {
  className?: string;
  attrs?: Record<string, string>;
  style?: Partial<Record<"backgroundColor" | "color", string>>;
  text?: string;
}

/** Creates an HTML element. Text is always set as text, never parsed as HTML. */
export const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  { className, attrs, style, text }: ElementProps = {},
  children: Node[] = [],
): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (attrs) for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  if (style) Object.assign(element.style, style);
  if (text !== undefined) element.textContent = text;
  element.append(...children);
  return element;
};

/** Creates a single-path SVG icon. */
export const icon = (path: string, viewBox: string, fill: string, pathAttrs: Record<string, string> = {}) => {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const pathEl = document.createElementNS(SVG_NS, "path");
  pathEl.setAttribute("d", path);
  pathEl.setAttribute("fill", fill);
  for (const [name, value] of Object.entries(pathAttrs)) pathEl.setAttribute(name, value);
  svg.append(pathEl);
  return svg;
};

/** Splits text on newlines into text nodes separated by `<br>`, so line breaks survive without HTML parsing. */
export const multiline = (text: string): Node[] =>
  text
    .split(/\r\n|\r|\n/)
    .flatMap((line, index) =>
      index === 0 ? [document.createTextNode(line)] : [h("br"), document.createTextNode(line)],
    );
