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
/** Space above the pinned heading or first new message, and height of the top fade mask. */
export const MARGIN = 28;
/** Bottom padding below the spacer. */
const BOTTOM_PAD = 8;

/** Decides what part of the conversation is in view, and tells the conversation which messages the Visitor saw. */
export const createScroller = (options: {
  view: HTMLElement;
  list: MessageList;
  /** Spacer below the messages so a newly sent heading can stand at the top of the view. */
  room: HTMLElement;
  conversation: Conversation;
  /** Is the chat open, with nothing in front of the messages? */
  isInSight: () => boolean;
  /** The position or the size changed. */
  onMove: () => void;
  /** The Visitor scrolled the messages themselves, or the viewport resized. */
  onInterrupt?: () => void;
}): Scroller => {
  const { view, list, room, conversation } = options;
  view.style.setProperty("--fade", `${MARGIN}px`);
  let state = conversation.getState();
  /** The Visitor is at the end, and stays there when messages arrive. */
  let isAtEnd = true;
  /** Since the chat was opened, the news were shown once. */
  let isPlaced = false;
  let position = 0;
  /** The Visitor's current turn heading (or its immediately preceding prompt) standing at the top of the view. */
  let headKey: string | null = null;
  /** True while the view keeps `headKey` at the top and lets the answer grow below it. */
  let isPinned = false;
  /** Our own programmatic scroll target, so its async scroll event does not unpin the heading. */
  let expectedTop: number | null = null;
  let lastSize = 0;
  const viewSize = () => view.clientWidth + view.clientHeight * 1e5;

  const setScrollTop = (top: number) => {
    const before = view.scrollTop;
    view.scrollTop = Math.max(0, top);
    if (view.scrollTop !== before) expectedTop = view.scrollTop;
  };
  const setRoom = (px: number) => {
    const height = `${Math.max(0, Math.round(px))}px`;
    if (room.style.height !== height) room.style.height = height;
  };
  const measure = () => {
    isAtEnd = view.scrollHeight - view.scrollTop - view.clientHeight < END;
    position = view.scrollTop;
  };
  const topOf = (item: ChatItem | undefined) => {
    const row = item && list.find(item.key);
    return row ? row.getBoundingClientRect().top - view.getBoundingClientRect().top : null;
  };
  const headElement = () => (headKey ? (list.find(headKey) ?? null) : null);

  /** Sizes the spacer so `head` can sit at `MARGIN` from the top while answers grow into the space below it. */
  const sizeRoom = () => {
    const head = headElement();
    if (!head || !view.clientHeight) return setRoom(0);
    setRoom(
      view.clientHeight - (room.getBoundingClientRect().top - head.getBoundingClientRect().top) - MARGIN - BOTTOM_PAD,
    );
  };
  const pinHead = () => {
    const head = headElement();
    if (!head) return;
    sizeRoom();
    const delta = head.getBoundingClientRect().top - view.getBoundingClientRect().top - MARGIN;
    if (Math.abs(delta) > 0.5) setScrollTop(view.scrollTop + delta);
    measure();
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
  const keepAnchor = (anchor: ChatItem | undefined, anchorTop: number | null) => {
    const top = topOf(anchor);
    if (top !== null && anchorTop !== null && Math.abs(top - anchorTop) > 0.5)
      setScrollTop(view.scrollTop + top - anchorTop);
  };

  const toEnd = () => {
    setScrollTop(view.scrollHeight);
    measure();
  };
  const toNews = () => {
    isPinned = false;
    const received = state.items.filter(({ sender }) => sender === "business");
    const first = state.unreadCount ? received[Math.max(received.length - state.unreadCount, 0)] : undefined;
    const wasTop = topOf(first);
    toEnd();
    const top = topOf(first);
    // If the first unread message begins on the upper half already (e.g. a single long answer), stay at the end
    if (top !== null && top < MARGIN && (wasTop === null || wasTop > view.clientHeight / 2)) {
      setScrollTop(view.scrollTop + top - MARGIN);
      measure();
    }
    look();
    options.onMove();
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

  const scrolled = () => {
    // A hidden chat has no size, and its position is lost
    if (!view.clientHeight) return;
    const isProgrammatic =
      (expectedTop !== null && Math.abs(view.scrollTop - expectedTop) <= 2) || Math.abs(view.scrollTop - position) <= 2;
    expectedTop = null;
    if (isProgrammatic) return;
    isPinned = false;
    measure();
    options.onInterrupt?.();
    look();
    options.onMove();
    if (view.scrollTop < TOP && isPlaced && state.hasOlder && !state.isLoadingOlder) conversation.loadOlder();
  };
  view.addEventListener("scroll", scrolled);
  // The on-screen keyboard, a notice or a longer draft takes space from the messages
  let frame = 0;
  const observer = new ResizeObserver(() => {
    if (!view.clientHeight) return;
    const now = viewSize();
    if (now === lastSize) return;
    lastSize = now;
    options.onInterrupt?.();
    if (isPinned && headElement()) pinHead();
    else if (isAtEnd && state.items.length) {
      sizeRoom();
      toEnd();
    } else if (state.items.length) {
      const anchor = firstInView(state.items);
      const anchorTop = topOf(anchor);
      sizeRoom();
      keepAnchor(anchor, anchorTop);
    }
    // Both can change the size again. In here the browser would report that to the page as an error
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      measure();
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
      isPlaced = isPinned = false;
      headKey = expectedTop = null;
      setRoom(0);
    },
    uncovered: look,
    restore: () => setScrollTop(position),
    update(next, draw) {
      // The Visitor can have scrolled a moment ago. The browser tells of it later, and until then we would take them back
      if (viewSize() === lastSize) scrolled();
      const before = state;
      const anchor = isAtEnd || isPinned ? undefined : firstInView(before.items);
      const anchorTop = topOf(anchor);
      const last = next.items[next.items.length - 1];
      const isNewLast = Boolean(last && last.key !== before.items[before.items.length - 1]?.key);
      const isOwnNew = isNewLast && last?.status === "sending";
      state = next;
      const { mustSee } = draw();

      if (!state.items.length) {
        headKey = null;
        isPinned = false;
        setRoom(0);
        if (mustSee) toEnd();
      } else {
        if (isOwnNew || (isNewLast && last?.sender === "visitor" && isPlaced && (isAtEnd || isPinned))) {
          const previous = state.items[state.items.length - 2];
          headKey = last!.replyTo && previous?.id === last!.replyTo ? previous.key : last!.key;
          isPinned = true;
        } else if (headKey && !list.find(headKey)) {
          headKey = null;
          isPinned = false;
        }

        sizeRoom();
        if (isOwnNew) {
          isPlaced = state.phase !== "loading";
          pinHead();
        } else if (!isPlaced && options.isInSight()) {
          isPinned = false;
          toNews();
          isPlaced = state.phase !== "loading";
        } else if (mustSee) {
          if (isPinned && room.style.height !== "0px") pinHead();
          else {
            isPinned = false;
            toEnd();
          }
        } else if (isPinned) {
          pinHead();
        } else if (isAtEnd) {
          toNews();
        } else {
          keepAnchor(anchor, anchorTop);
        }
      }
      measure();
      const heightBefore = view.clientHeight;
      options.onMove();
      if (view.clientHeight !== heightBefore && isPinned) pinHead();
      lastSize = viewSize();
      look();
    },
  };
};
