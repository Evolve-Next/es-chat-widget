import type { ChatItem, Conversation, ConversationState } from "../conversation";
import type { MessageList } from "./messages";

export interface Scroller {
  destroy(): void;
  /** Runs `draw`, which shows `state`, and keeps the Visitor at the messages they are looking at. */
  update(state: ConversationState, draw: () => { mustSee: boolean }): void;
  /** Shows the first message that was not seen yet, or else the end. */
  toNews(): void;
  /** Are there new messages further down? */
  hasNewsBelow(): boolean;
  /** The chat was opened: starts at the news again. */
  opened(): void;
  /** Nothing is in front of the messages any more: those in view count as seen. */
  uncovered(): void;
  /** Goes back to where it was after the browser forgot the position. */
  restore(): void;
}

/** This close to the end counts as being there. */
const END = 40;
/** This close to the top, older messages are loaded. */
const TOP = 200;
/** Space above the first new message. */
const MARGIN = 12;

/** Decides what part of the conversation is in view, and tells the conversation which messages the Visitor saw. */
export const createScroller = (options: {
  view: HTMLElement;
  list: MessageList;
  conversation: Conversation;
  /** Is the chat open, with nothing in front of the messages? */
  isInSight: () => boolean;
  /** The position or the size changed. */
  onMove: () => void;
}): Scroller => {
  const { view, list, conversation } = options;
  let state = conversation.getState();
  /** The Visitor is at the end, and stays there when messages arrive. */
  let isAtEnd = true;
  /** Since the chat was opened, the news were shown once. */
  let isPlaced = false;
  let position = 0;

  const measure = () => {
    isAtEnd = view.scrollHeight - view.scrollTop - view.clientHeight < END;
    position = view.scrollTop;
  };
  const topOf = (item: ChatItem | undefined) => {
    const row = item && list.find(item.key);
    return row ? row.getBoundingClientRect().top - view.getBoundingClientRect().top : null;
  };

  /** How many messages have this side above `line`. By halves: there can be thousands, and this runs while somebody scrolls. */
  const countAbove = (items: ChatItem[], line: number, side: "top" | "bottom") => {
    let from = 0;
    let to = items.length;
    while (from < to) {
      const middle = (from + to) >> 1;
      const row = list.find(items[middle]!.key);
      if (row && row.getBoundingClientRect()[side] < line) from = middle + 1;
      else to = middle;
    }
    return from;
  };
  /** The first message whose top is in view. */
  const firstInView = (items: ChatItem[]) => items[countAbove(items, view.getBoundingClientRect().top, "top")];

  const toEnd = () => {
    view.scrollTop = view.scrollHeight;
    measure();
  };
  const toNews = () => {
    const received = state.items.filter(({ sender }) => sender === "business");
    const first = state.unreadCount ? received[Math.max(received.length - state.unreadCount, 0)] : undefined;
    toEnd();
    const top = topOf(first);
    if (top === null || top >= MARGIN) return;
    view.scrollTop += top - MARGIN;
    measure();
  };

  /** A message counts as seen once its end was in view, and with it all before it. */
  const look = () => {
    if (!state.unreadCount || state.phase !== "active" || !isPlaced || !options.isInSight()) return;
    const { top, bottom } = view.getBoundingClientRect();
    // Rounding can put the end of the last one a little below the line
    for (let index = countAbove(state.items, bottom + 1, "bottom") - 1; index >= 0; index--) {
      const { sender, id, key } = state.items[index]!;
      if (sender !== "business" || !id) continue;
      if (list.find(key)!.getBoundingClientRect().bottom > top) conversation.markViewed(id);
      return;
    }
  };

  view.addEventListener("scroll", () => {
    // A hidden chat has no size, and its position is lost
    if (!view.clientHeight) return;
    measure();
    look();
    options.onMove();
    if (view.scrollTop < TOP && isPlaced && state.hasOlder && !state.isLoadingOlder) conversation.loadOlder();
  });
  // The on-screen keyboard, a notice or a longer draft takes space from the messages
  let frame = 0;
  const observer = new ResizeObserver(() => {
    if (!view.clientHeight) return;
    if (isAtEnd && state.items.length) toEnd();
    // Both can change the size again. In here the browser would report that to the page as an error
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      look();
      options.onMove();
    });
  });
  observer.observe(view);

  return {
    destroy() {
      observer.disconnect();
      cancelAnimationFrame(frame);
    },
    toNews,
    hasNewsBelow: () => isPlaced && state.unreadCount > 0 && !isAtEnd,
    opened() {
      isPlaced = false;
    },
    uncovered: look,
    restore() {
      view.scrollTop = position;
    },
    update(next, draw) {
      const before = state;
      // What the Visitor looks at: the first message that is in view
      const anchor = isAtEnd ? undefined : firstInView(before.items);
      const anchorTop = topOf(anchor);
      const last = next.items[next.items.length - 1];
      const isOwnNew = last?.status === "sending" && last.key !== before.items[before.items.length - 1]?.key;
      state = next;
      const { mustSee } = draw();

      if (!state.items.length) {
        if (mustSee) toEnd();
      } else if (!isPlaced && options.isInSight()) {
        toNews();
        isPlaced = state.phase !== "loading";
      } else if (isOwnNew || mustSee) {
        toEnd();
      } else if (isAtEnd) {
        toNews();
      } else {
        const top = topOf(anchor);
        if (top !== null && anchorTop !== null) view.scrollTop += top - anchorTop;
      }
      measure();
      look();
    },
  };
};
