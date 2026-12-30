/**
 * Calls `onChange` when a direct child of the document, `<html>` or `<body>` is added or removed, also after the page
 * has swapped one of these for another. It looks no deeper, so a busy page costs nothing.
 */
export const watchPage = (onChange: () => void, doc: Document = document) => {
  const observer = new MutationObserver(() => {
    observe();
    onChange();
  });
  const observe = () => {
    observer.disconnect();
    for (const node of [doc, doc.documentElement, doc.body]) if (node) observer.observe(node, { childList: true });
  };
  observe();
  return () => observer.disconnect();
};

/** How often in a minute a page may take the chat out of the same body before the chat stays out. */
const REMOVAL_LIMIT = 5;

/**
 * Puts the element at the end of `<body>` and back there when the page swaps or empties its body, as Turbo and
 * client-side rendering do. A page that keeps removing the element itself wins.
 *
 * @param onAttach - Called each time the element is put on the page
 * @param onGiveUp - Called when the page has won
 */
export const keepOnPage = (
  element: HTMLElement,
  onAttach: () => void,
  onGiveUp: () => void,
  doc: Document = document,
) => {
  let body: HTMLElement | null = null;
  let removals: number[] = [];
  const attach = () => {
    if (element.isConnected || !doc.body) return;
    if (doc.body === body) {
      const now = Date.now();
      removals = [...removals.filter((time) => now - time < 60_000), now];
      if (removals.length > REMOVAL_LIMIT) {
        stop();
        onGiveUp();
        return;
      }
    }
    body = doc.body;
    // A page restored from a snapshot (Turbo) brings an empty copy of the element
    for (const copy of doc.querySelectorAll(element.localName)) copy.remove();
    body.append(element);
    onAttach();
  };
  const stop = watchPage(attach, doc);
  attach();
};
