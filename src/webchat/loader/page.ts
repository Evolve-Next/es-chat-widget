/**
 * Calls `onChange` when a direct child of the document, `<html>` or `<body>` is added or removed, also after the page
 * has swapped one of these for another. It looks no deeper, so a busy page costs nothing.
 */
export const watchPage = (onChange: (changes: MutationRecord[]) => void, doc: Document = document) => {
  const observer = new MutationObserver((changes) => {
    observe();
    onChange(changes);
  });
  const observe = () => {
    observer.disconnect();
    for (const node of [doc, doc.documentElement, doc.body]) if (node) observer.observe(node, { childList: true });
  };
  observe();
  return () => observer.disconnect();
};

/** How often a page may take out the chat and nothing else, however slowly, before the chat stays out. */
const REMOVAL_LIMIT = 5;

/**
 * A page can also undo the chat by drawing its whole body again. Page views look the same, so this counts only bodies
 * that lasted less than `SETTLED_MS`, one after the other: 1000 of them, or 25 if the page left the browser no pause.
 */
const REDRAW_LIMIT = 1000;
const NO_PAUSE_COST = 40;
const SETTLED_MS = 1000;

/**
 * Puts the element at the end of `<body>` and back there when the page swaps or empties its body, as Turbo, htmx and
 * client-side rendering do. A page that is after the element itself wins.
 *
 * @param onAttach - Called each time the element is put on the page
 * @param onGiveUp - Called when the page has won
 * @returns a function that takes the element away for good
 */
export const keepOnPage = (
  element: HTMLElement,
  onAttach: () => void,
  onGiveUp: () => void,
  doc: Document = document,
): (() => void) => {
  let removals = 0;
  let redraws = 0;
  let settling: ReturnType<typeof setTimeout> | undefined;
  // A message arrives only after the browser has had a turn, so never while a page and this script answer each other
  let hasPaused = true;
  const turn = new MessageChannel();
  turn.port1.onmessage = () => (hasPaused = true);

  const attach = () => {
    // A page restored from a snapshot (Turbo) brings an empty copy of the element
    for (const copy of doc.querySelectorAll(element.localName)) copy.remove();
    doc.body.append(element);
    hasPaused = false;
    turn.port2.postMessage(null);
    settling = setTimeout(() => (redraws = 0), SETTLED_MS);
    onAttach();
  };

  const stopWatching = watchPage((changes) => {
    if (element.isConnected || !doc.body) return;
    clearTimeout(settling);
    const removed = changes.flatMap((change) => [...change.removedNodes]);
    if (removed.every((node) => node === element)) removals++;
    redraws += hasPaused ? 1 : NO_PAUSE_COST;
    if (removals <= REMOVAL_LIMIT && redraws < REDRAW_LIMIT) return attach();
    stop();
    onGiveUp();
  }, doc);
  const stop = () => {
    stopWatching();
    clearTimeout(settling);
    turn.port1.close();
  };
  attach();
  return () => {
    stop();
    element.remove();
  };
};
