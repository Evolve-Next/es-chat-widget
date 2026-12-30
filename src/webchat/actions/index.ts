/**
 * What a Visitor can do with a message besides reading it, without a screen: answer a prompt and react. The rules are
 * those of the message decision; the API has the last word, and the engine delivers.
 */
import type { ChatItem, Conversation, ConversationState, Option, Question, ReplyKind } from "../conversation";
import { Observable } from "../media/observable";

export type { Calendar, CalendarDay } from "./dates";
export { calendar } from "./dates";
export { mapsLink, safeLink } from "./links";
export type { LocationRefusal, LocationShare, LocationState } from "./location";
export { createLocation, locationProblem } from "./location";

/** Shown at a prompt whose answer came too late. */
export const STALE_TEXT = "This option is no longer available. Please use the latest options.";
/** Shown at a message whose reaction has the notice `failed`. */
export const REACTION_FAILED_TEXT = "Your reaction was not sent. Please try again.";

export interface Choice {
  /**
   * - `open` — not answered
   * - `sending` — the Visitor chose, and the API has not accepted it yet
   * - `failed` — the choice did not get through. The same one again repeats it, another one replaces it
   * - `answered` — for good
   * - `closed` — not answered, and too late now
   */
  state: "open" | "sending" | "failed" | "answered" | "closed";
  /** The option to highlight. */
  selectedOptionId: string | null;
  /** False: show all options as disabled. */
  canChoose: boolean;
  /** `stale`: the Visitor's last choice came too late, show `STALE_TEXT`. `failed`: it was not sent. */
  notice: "stale" | "failed" | null;
}

export interface Actions {
  /** How to show a prompt; null for anything else. */
  choice(item: ChatItem): Choice | null;
  /** Answers a prompt. @returns the key of the new message, or null when this cannot be chosen now */
  choose(promptId: string, optionId: string): string | null;
  canReact(item: ChatItem): boolean;
  /** The Visitor's reaction to a message, also when it is still on its way. */
  reaction(item: ChatItem): string | null;
  /** `failed`: the Visitor's last reaction was not sent. The same emoji again repeats it, if it still shows. */
  reactionNotice(item: ChatItem): "failed" | null;
  /** Reacts, replaces the reaction, or removes it when it is the same emoji. @returns false when it is not possible */
  react(messageId: string, emoji: string): boolean;
  /** Hears when `choice` or `reaction` can have changed without a change of the conversation itself. */
  subscribe(listener: () => void): () => void;
  destroy(): void;
}

const REPLY: Record<Question["kind"], ReplyKind> = {
  button: "button_reply",
  list: "list_reply",
  date_picker: "date_reply",
  csat: "csat_reply",
};

/** Characters of the contract's `Emoji`. */
const EMOJI_LENGTH = 16;

/** Every option of a prompt, in order. */
export const optionsOf = (question: Question): Option[] => {
  switch (question.kind) {
    case "list":
      return question.sections.flatMap(({ options }) => options);
    case "date_picker":
      return question.dates;
    default:
      return question.options;
  }
};

const submissionOf = ({ content }: ChatItem) => (content.type === "outgoing" ? content.submission : null);

/** The option that an outgoing answer names. */
const chosenIn = (item: ChatItem): string | null => {
  const submission = submissionOf(item);
  if (submission?.type !== "interactive") return null;
  const { type, [type]: reply } = submission.interactive;
  return (reply as { id: string }).id;
};

/** The lines of the chat: a reaction on its way is none, it shows at its message. */
export const visibleItems = ({ items }: ConversationState): ChatItem[] =>
  items.filter((item) => submissionOf(item)?.type !== "reaction");

/** The words of the Visitor's answer to a prompt, also while it is sent; null for other messages. */
export const choiceTitle = ({ items }: ConversationState, item: ChatItem): string | null => {
  if (item.content.type === "reply") return item.content.title;
  const optionId = chosenIn(item);
  const prompt = optionId && items.find(({ id }) => id === item.replyTo)?.content;
  if (!prompt || prompt.type !== "prompt") return null;
  return optionsOf(prompt.question).find(({ id }) => id === optionId)?.title ?? null;
};

interface PendingReaction {
  /** Of the message that carries it. */
  key: string;
  /** Empty: remove. */
  emoji: string;
  /** What the Visitor wants by now, if that is something else. */
  next: string | null;
  /** The message's reactions when it was sent. A new object means that the conversation has moved on. */
  before: ChatItem["reactions"];
  /** The reaction that the API had before this one, as far as we know. The conversation may still have to show it. */
  was: string;
}

export const createActions = (
  chat: Pick<Conversation, "getState" | "subscribe" | "send" | "retry" | "discard" | "secret">,
): Actions => {
  /** The API said that these can no longer be answered. The conversation itself may not know it yet. */
  const stale = new Set<string>();
  /** Prompts whose last answer was refused for another reason. */
  const refused = new Set<string>();
  const reactions = new Map<string, PendingReaction>();
  /** Messages whose last reaction was refused. */
  const unreacted = new Set<string>();
  const changes = new Observable(0);

  const find = (id: string) => {
    // Another tab may have started a new conversation just now: the engine finds out here
    chat.secret();
    return chat.getState().items.find((item) => item.id === id);
  };
  const byKey = (key: string) => chat.getState().items.find((item) => item.key === key);
  const answerTo = (id: string) =>
    chat.getState().items.find((item) => item.replyTo === id && item.content.type === "outgoing");

  const choice = ({ id, content }: ChatItem): Choice | null => {
    if (content.type !== "prompt" || !id) return null;
    const { capabilities, phase, ended } = chat.getState();
    const isAllowed = content.question.kind === "csat" ? capabilities.canSubmitCsat : capabilities.canSend;
    const canChoose = isAllowed && phase === "active" && !ended;
    const notice = stale.has(id) ? "stale" : null;
    if (content.state !== "open") {
      return { state: content.state, selectedOptionId: content.selectedOptionId, canChoose: false, notice };
    }
    if (notice) return { state: "closed", selectedOptionId: null, canChoose: false, notice };
    const answer = answerTo(id);
    if (!answer) {
      return { state: "open", selectedOptionId: null, canChoose, notice: refused.has(id) ? "failed" : null };
    }
    const selectedOptionId = chosenIn(answer);
    if (answer.status === "failed") return { state: "failed", selectedOptionId, canChoose, notice: "failed" };
    const state = answer.status === "sending" ? "sending" : "answered";
    return { state, selectedOptionId, canChoose: false, notice };
  };

  const choose = (promptId: string, optionId: string): string | null => {
    const item = find(promptId);
    if (item?.content.type !== "prompt" || !choice(item)?.canChoose) return null;
    const { question } = item.content;
    if (!optionsOf(question).some(({ id }) => id === optionId)) return null;
    const failed = answerTo(promptId);
    if (failed && chosenIn(failed) === optionId) {
      chat.retry(failed.key);
      return failed.key;
    }
    if (failed) chat.discard(failed.key);
    refused.delete(promptId);
    const type = REPLY[question.kind];
    return chat.send({ type: "interactive", reply_to: promptId, interactive: { type, [type]: { id: optionId } } });
  };

  const canReact = ({ id, sender }: ChatItem) => {
    const { capabilities, phase, ended } = chat.getState();
    return id !== null && sender === "business" && capabilities.canReact && phase === "active" && !ended;
  };

  const reaction = ({ id, reactions: known }: ChatItem): string | null => {
    const pending = id ? reactions.get(id) : undefined;
    return (pending ? (pending.next ?? pending.emoji) : known.visitor) || null;
  };

  const sendReaction = (item: ChatItem, messageId: string, emoji: string, was: string): boolean => {
    // In place before the engine announces the new message
    const pending: PendingReaction = { key: "", emoji, next: null, before: item.reactions, was };
    reactions.set(messageId, pending);
    unreacted.delete(messageId);
    const key = chat.send({ type: "reaction", reaction: { message_id: messageId, emoji } });
    if (key) pending.key = key;
    else reactions.delete(messageId);
    return key !== null;
  };

  const reactionNotice = ({ id }: ChatItem): "failed" | null => {
    const pending = id ? reactions.get(id) : undefined;
    const isFailed = pending ? byKey(pending.key)?.status === "failed" : Boolean(id && unreacted.has(id));
    return isFailed ? "failed" : null;
  };

  const react = (messageId: string, emoji: string): boolean => {
    const item = find(messageId);
    if (!item || !canReact(item) || !emoji || [...emoji].length > EMOJI_LENGTH) return false;
    const shown = reaction(item);
    // The wanted state and not a toggle, so that a repeated request changes nothing
    const wanted = shown === emoji ? "" : emoji;
    const pending = reactions.get(messageId);
    if (!pending) return sendReaction(item, messageId, wanted, item.reactions.visitor ?? "");
    const carrier = byKey(pending.key);
    if (carrier?.status === "failed") {
      if (shown === emoji) {
        chat.retry(carrier.key);
        return true;
      }
      // Without its reaction it would be sorted out as one that is done
      reactions.delete(messageId);
      chat.discard(carrier.key);
      return sendReaction(item, messageId, emoji, pending.was);
    }
    // Accepted, and only its event is not here yet
    if (pending.key && !carrier) return sendReaction(item, messageId, wanted, pending.emoji);
    pending.next = wanted;
    changes.set(changes.getState() + 1);
    return true;
  };

  /** Sorts out what became of answers and reactions. */
  const follow = ({ phase, items }: ConversationState) => {
    if (phase === "welcome") {
      stale.clear();
      refused.clear();
      reactions.clear();
      unreacted.clear();
      return;
    }
    let isNews = false;
    for (const item of items) {
      const submission = submissionOf(item);
      if (item.status !== "failed" || !submission) continue;
      if (submission.type === "interactive") {
        const promptId = submission.reply_to;
        const prompt = items.find(({ id }) => id === promptId)?.content;
        const isOpen = prompt?.type !== "prompt" || prompt.state === "open";
        if (item.canRetry && isOpen) continue;
        if (!isOpen && prompt.selectedOptionId !== chosenIn(item)) stale.add(promptId);
        if (isOpen) (item.failure === "STALE_INTERACTION" ? stale : refused).add(promptId);
      } else if (submission.type === "reaction" && !item.canRetry) {
        reactions.delete(submission.reaction.message_id);
        unreacted.add(submission.reaction.message_id);
      } else {
        continue;
      }
      isNews = true;
      chat.discard(item.key);
    }
    for (const [messageId, pending] of [...reactions]) {
      if (!pending.key) continue;
      const item = items.find(({ id }) => id === messageId);
      const now = item?.reactions.visitor ?? "";
      const isThere = item !== undefined && item.reactions !== pending.before && now === pending.emoji;
      const carrier = items.find(({ key }) => key === pending.key);
      if (carrier && carrier.status !== "failed") continue;
      if (carrier && !isThere && pending.next === null) {
        // Not sent. It stays in sight, and the engine tries again when the connection is back
        isNews = true;
        continue;
      }
      if (item && pending.next !== null && pending.next !== pending.emoji) {
        sendReaction(item, messageId, pending.next, carrier ? pending.was : pending.emoji);
      } else if (!item || isThere || (item.reactions !== pending.before && now !== pending.was)) {
        reactions.delete(messageId);
      } else {
        continue;
      }
      isNews = true;
      if (carrier) chat.discard(carrier.key);
    }
    if (isNews) changes.set(changes.getState() + 1);
  };

  return {
    choice,
    choose,
    canReact,
    reaction,
    reactionNotice,
    react,
    subscribe: (listener) => changes.subscribe(() => listener()),
    destroy: chat.subscribe(follow),
  };
};
