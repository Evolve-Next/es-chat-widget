/** A conversation without an API, standing still in any state: for Storybook and for tests of the screen. */
import type { ChatItem, Conversation, ConversationState } from "../conversation";
import type { Content } from "../conversation/message";

const EMPTY: ConversationState = {
  phase: "welcome",
  items: [],
  hasOlder: false,
  isLoadingOlder: false,
  unreadCount: 0,
  connection: null,
  isOnline: true,
  businessTyping: false,
  isVerifying: false,
  limitedUntil: null,
  isAvailable: true,
  capabilities: { canStart: true, canSend: true, canUpload: false, canReact: false, canSubmitCsat: false },
  ended: null,
  resetCount: 0,
  isResetIncomplete: false,
  isMemoryOnly: false,
};

let count = 0;
export const sampleItem = (
  sender: ChatItem["sender"],
  content: string | Content,
  more: Partial<ChatItem> = {},
): ChatItem => {
  const key = `sample_${++count}`;
  return {
    key,
    id: key,
    sender,
    createdAt: "2026-12-29T10:30:00Z",
    status: sender === "visitor" ? "read" : null,
    failure: null,
    canRetry: false,
    content: typeof content === "string" ? { type: "text", text: content } : content,
    replyTo: null,
    reactions: {},
    ...more,
  };
};

export interface SampleConversation extends Conversation {
  /** Changes the state, as the API or another tab would. */
  set(change: Partial<ConversationState>): void;
}

/** What a Visitor does here changes the screen, and nothing else. */
export const sampleConversation = (start: Partial<ConversationState> = {}): SampleConversation => {
  let state: ConversationState = { ...EMPTY, ...start };
  const listeners = new Set<(state: ConversationState) => void>();
  const set = (change: Partial<ConversationState>) => {
    state = { ...state, ...change };
    listeners.forEach((listener) => listener(state));
  };
  return {
    set,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(content) {
      if (typeof content !== "string" || state.ended) return null;
      const item = sampleItem("visitor", content, { status: "sent" });
      set({ phase: "active", items: [...state.items, item] });
      return item.key;
    },
    retry: (key) =>
      set({
        items: state.items.map((item) =>
          item.key === key ? { ...item, status: "sent", failure: null, canRetry: false } : item,
        ),
      }),
    discard: (key) => set({ items: state.items.filter((item) => item.key !== key) }),
    confirmNewChat: () => set({ ended: null }),
    declineNewChat: () => set({ ended: null }),
    reset: () => set({ phase: "welcome", items: [] }),
    checkAvailability: () => set({}),
    markViewed: () => {},
    id: () => (state.phase === "active" ? "sample" : null),
    secret: () => (state.phase === "active" ? "sample-secret" : null),
    reportFailure: () => {},
    typing: () => {},
    loadOlder: () => {},
    open: () => {},
    minimise: () => {},
    destroy: () => {},
  };
};
