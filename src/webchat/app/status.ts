import type { ConversationState } from "../conversation";

/** What keeps a message from going through, or a chat from going on. */
export type Status = "offline" | "outdated" | "ended" | "unavailable" | "limited" | "reconnecting";

/** The most important one. The others wait: several at once would say more than a Visitor can act on. */
export const statusOf = (state: ConversationState): Status | null => {
  if (!state.isOnline) return "offline";
  if (state.phase === "outdated") return "outdated";
  if (state.ended) return "ended";
  if (!state.isAvailable) return "unavailable";
  if (state.limitedUntil) return "limited";
  return state.connection === "reconnecting" ? "reconnecting" : null;
};
