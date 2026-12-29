import { element, safeLink } from "./dom";

/** The text grammar is deliberately small. Every non-token is a literal text node, never HTML. */
const tokenPattern =
  /(```[\s\S]+?```|`[^`\n]+`|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|(?:https?:\/\/|mailto:|tel:)[^\s<>]+)/gi;
export function renderFormatted(target: HTMLElement, text: string) {
  const doc = target.ownerDocument;
  let at = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const whole = match[0],
      index = match.index;
    target.append(doc.createTextNode(text.slice(at, index)));
    if (whole.startsWith("```")) target.append(element(doc, "code", whole.slice(3, -3)));
    else if (whole.startsWith("`")) target.append(element(doc, "code", whole.slice(1, -1)));
    else if (whole.startsWith("*")) target.append(element(doc, "strong", whole.slice(1, -1)));
    else if (whole.startsWith("_")) target.append(element(doc, "em", whole.slice(1, -1)));
    else if (whole.startsWith("~")) target.append(element(doc, "s", whole.slice(1, -1)));
    else {
      const href = safeLink(whole, ["https:", "http:", "mailto:", "tel:"]);
      target.append(
        href
          ? element(doc, "a", whole, { href, target: "_blank", rel: "noopener noreferrer" })
          : doc.createTextNode(whole),
      );
    }
    at = index + whole.length;
  }
  target.append(doc.createTextNode(text.slice(at)));
}
