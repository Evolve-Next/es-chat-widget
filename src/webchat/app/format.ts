import { h } from "../../core/dom";

/** WhatsApp-style markers and the element each one becomes. */
const MARKERS: Record<string, "strong" | "em" | "s"> = { "*": "strong", _: "em", "~": "s" };
const LINK = /^(?:https?:\/\/|mailto:|tel:)[^\s<>"`]+/i;
const SAFE_PROTOCOLS = ["http:", "https:", "mailto:", "tel:"];

const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);

/** A link in a new tab; null when `address` is none that is safe to open. */
export const link = (address: string, text = address): Node | null => {
  try {
    const url = new URL(address);
    if (!SAFE_PROTOCOLS.includes(url.protocol)) return null;
    return h("a", { attrs: { href: url.href, target: "_blank", rel: "noopener noreferrer" }, text });
  } catch {
    return null;
  }
};

/** Without the punctuation and the closing markers at the end. A pattern would take far longer for a hostile text. */
const withoutEnd = (address: string): string => {
  let end = address.length;
  while (end && ".,;:!?'\")]}*_~".includes(address[end - 1] as string)) end--;
  return address.slice(0, end);
};

/** Index of the marker that closes the one at `start`, on the same line; -1 if none does. */
const closing = (text: string, start: number): number => {
  const marker = text[start];
  if (isWord(text[start - 1]) || isSpace(text[start + 1]) || text[start + 1] === marker) return -1;
  for (let at = start + 2; at < text.length && text[at] !== "\n"; at++) {
    if (text[at] === marker && !isSpace(text[at - 1]) && !isWord(text[at + 1])) return at;
  }
  return -1;
};

/**
 * Renders text with WhatsApp-style formatting: `*bold*`, `_italic_`, `~strikethrough~`, backtick code, line breaks and
 * links. Only builds elements and text nodes, so HTML in the text shows as typed. Links open http, https, mailto and tel
 * addresses only.
 */
export const formatted = (text: string): Node[] => {
  const nodes: Node[] = [];
  let plain = "";
  const push = (node: Node) => {
    if (plain) nodes.push(document.createTextNode(plain));
    plain = "";
    nodes.push(node);
  };

  let at = 0;
  while (at < text.length) {
    const char = text[at] as string;

    if (char === "`") {
      const fence = text.startsWith("```", at) ? "```" : "`";
      const end = text.indexOf(fence, at + fence.length);
      const code = end < 0 ? "" : text.slice(at + fence.length, end);
      if (code.trim() && (fence === "```" || !code.includes("\n"))) {
        push(h("code", { text: code }));
        at = end + fence.length;
        continue;
      }
    } else if (char in MARKERS) {
      const end = closing(text, at);
      if (end > 0) {
        push(h(MARKERS[char] as "strong", {}, formatted(text.slice(at + 1, end))));
        at = end + 1;
        continue;
      }
    } else if (/[hmt]/i.test(char) && !isWord(text[at - 1])) {
      // Punctuation (and closing formatting markers) after an address belongs to the sentence
      const address = withoutEnd(LINK.exec(text.slice(at))?.[0] ?? "");
      const node = address ? link(address) : null;
      if (address && node) {
        push(node);
        at += address.length;
        continue;
      }
    } else if (char === "\n" || char === "\r") {
      push(h("br"));
      at += text.startsWith("\r\n", at) ? 2 : 1;
      continue;
    }

    plain += char;
    at++;
  }
  if (plain) nodes.push(document.createTextNode(plain));
  return nodes;
};
