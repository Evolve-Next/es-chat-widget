import type { ConversationState } from "../conversation";
import { APP_TEXT } from "../strings";
import type { MessageList } from "./messages";

/** More new messages than this are counted, not read out. */
const READ_OUT = 2;

/**
 * Reads out what is new in an open chat: each new message of the business once, and what became of the Visitor's own.
 * Not the history of a chat that was there already, and neither "Delivered" nor "Read", which can come for every message.
 */
export const createNews = (options: { businessName: string; list: MessageList; say(text: string): void }) => {
  const { businessName, list, say } = options;
  let isFollowing = false;
  /** The last message of the business so far. */
  let newest: string | null = null;
  const sending = new Set<string>();

  return {
    update({ phase, items }: ConversationState) {
      const results = new Set<string>();
      for (const { key, status, failure } of items) {
        if (status === "sending") sending.add(key);
        else if (sending.delete(key)) {
          results.add(status === "failed" ? (APP_TEXT.failures[failure!] ?? APP_TEXT.status.failed) : APP_TEXT.sentNow);
        }
      }
      results.forEach(say);

      const received = items.filter(({ sender }) => sender === "business");
      const last = received[received.length - 1]?.key ?? null;
      if (phase === "welcome") {
        // What comes next started here: all of it is new, also when the answer is faster than the first history
        isFollowing = true;
        newest = null;
      } else if (phase === "active") {
        const known = received.findIndex(({ key }) => key === newest);
        // A history that does not hold the last one was loaded anew: nobody knows what of it is news
        const fresh = isFollowing && (known !== -1 || newest === null) ? received.slice(known + 1) : [];
        if (fresh.length > READ_OUT) say(APP_TEXT.newMessages(fresh.length));
        else {
          for (const { key } of fresh) {
            say(`${businessName}: ${list.find(key)?.querySelector<HTMLElement>(".bubble")?.innerText}`);
          }
        }
        isFollowing = true;
        newest = last;
      }
    },
  };
};
