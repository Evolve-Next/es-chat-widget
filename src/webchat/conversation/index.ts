/**
 * The conversation of one Visitor with one business: everything behind the screen.
 *
 * `createConversation(options)` gives a state to read, a subscription, and what a Visitor can do. The chat draws the
 * state and calls the actions; it needs to know nothing about secrets, tabs, retries, cursors or sockets.
 */
import type { AvailabilityAnswer, Failure, Submission } from "../contract/visitor";
import { visitorApi } from "../contract/visitor-api";
import { backoff } from "./backoff";
import type { Connection } from "./live";
import { Live } from "./live";
import type { Capabilities, Change, Content, Message, Side } from "./message";
import type { Outgoing } from "./outbox";
import { canRetry, Outbox } from "./outbox";
import type { Ports } from "./ports";
import { Scope } from "./scope";
import type { Identity } from "./store";
import { Store } from "./store";
import { Stream } from "./stream";

export type { Connection } from "./live";
export type * from "./message";
export type { Ports } from "./ports";
export { hasStoredChat } from "./store";

/** One line of the chat, in the order in which to show it. */
export interface ChatItem {
  /** Stays the same while a message goes from sending to read. */
  key: string;
  /** Public ID; null until the API accepted the message. */
  id: string | null;
  sender: Side;
  /** ISO 8601 */
  createdAt: string;
  /** For the Visitor's messages. */
  status: "sending" | "sent" | "delivered" | "read" | "failed" | null;
  /** Of a failed message: the code of the contract, or `NETWORK`. */
  failure: string | null;
  /** Whether `retry(key)` can help. If not, offer the text for editing and `discard(key)`. */
  canRetry: boolean;
  /** `outgoing`: something else than a text on its way. */
  content: Content | { type: "outgoing"; submission: Submission };
  replyTo: string | null;
  reactions: Partial<Record<Side, string>>;
}

export interface ConversationState {
  /**
   * - `welcome` — no conversation yet. `items` can hold a first message that is being sent, or that failed.
   * - `loading` — there is one; its messages are not here yet
   * - `active`
   * - `hidden` — Web chat is not for this page any more: remove it
   * - `outdated` — this version may no longer talk to the API: ask to refresh the page
   */
  phase: "welcome" | "loading" | "active" | "hidden" | "outdated";
  items: ChatItem[];
  hasOlder: boolean;
  isLoadingOlder: boolean;
  /** Messages of the business that the Visitor has not seen. Minimised: the last known number. */
  unreadCount: number;
  /** null while the chat is minimised or there is no conversation. */
  connection: Connection | null;
  isOnline: boolean;
  businessTyping: boolean;
  /** The bot check is running. */
  isVerifying: boolean;
  /** Milliseconds since 1970: until then no message is accepted. The waiting one goes out by itself. */
  limitedUntil: number | null;
  /** False: show the unavailable message, keep the draft. Checked again every minute while the chat is open. */
  isAvailable: boolean;
  capabilities: Capabilities;
  /** The conversation ended by itself, and these texts were not sent. Send them with `confirmNewChat`. */
  ended: { reason: "expired" | "revoked"; drafts: string[] } | null;
  /** A reset is done here, but the API does not know it yet. */
  isResetIncomplete: boolean;
  /** The browser stores nothing: a reload or leaving the page may end the conversation. */
  isMemoryOnly: boolean;
}

export interface Conversation {
  getState(): ConversationState;
  /** @returns a function that ends the subscription */
  subscribe(listener: (state: ConversationState) => void): () => void;
  open(): void;
  minimise(): void;
  /** @returns the key of the new item, or null when nothing was sent: the text is empty, or see `ended` and `phase` */
  send(content: string | Submission): string | null;
  retry(key: string): void;
  /** Removes a failed message. */
  discard(key: string): void;
  /** The Visitor agrees that the unsent drafts start a new chat. */
  confirmNewChat(): void;
  /** The Visitor does not. The drafts are dropped here; put them back into the message field first. */
  declineNewChat(): void;
  /** "Start new chat", confirmed by the Visitor. */
  reset(): void;
  /** This message of the business is in view. Counts only while the chat is open and the page visible. */
  markViewed(id: string): void;
  /** true on every input, false when the message field is emptied or left. */
  typing(active: boolean): void;
  loadOlder(): void;
  /** "Try again" of the unavailable message. */
  checkAvailability(): void;
  destroy(): void;
}

export interface ConversationOptions {
  apiBase: string;
  widgetKey: string;
  ports: Ports;
  /** Something new from the business while nobody looks, in at most one tab: the moment for a sound. */
  onAlert?: () => void;
}

const UNREAD_MS = 30_000;
const AVAILABILITY_MS = 60_000;
/** Long enough for the storage of two tabs that write at the same moment to agree on the last word. */
const SETTLE_MS = 100;

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** One conversation of this browser, or the wait for the first message of one. */
interface Session {
  scope: Scope;
  outbox: Outbox;
  stream: Stream;
  /** null until the first send. */
  identity: Identity | null;
  live: Live | null;
  /** From open to minimise. */
  opened: Scope | null;
  /** Last answer of GET /unread, of this tab or another one. */
  unread: number;
  isLoadingOlder: boolean;
}

const ALL: Capabilities = { canStart: true, canSend: true, canUpload: false, canReact: false, canSubmitCsat: false };

export const createConversation = (options: ConversationOptions): Conversation => {
  const { ports } = options;
  const { clock, page } = ports;
  const api = visitorApi({ ...options, fetch: ports.fetch, clock });
  const store = new Store(ports.storage, options.widgetKey);
  const newId = (prefix: string, bytes = 16) => prefix + base64url(ports.randomBytes(bytes));
  const tab = newId("");
  const firstContact = page.firstContact();

  const listeners = new Set<(state: ConversationState) => void>();
  /** Until the page goes away. */
  const life = new Scope(clock);
  let isOpen = false;
  let stopped: "hidden" | "outdated" | null = null;
  let ended: ConversationState["ended"] = null;
  let capabilities: Capabilities = ALL;
  let isResetIncomplete = false;
  /** Identities under other widget keys were tried, and none is of this business. */
  let strangersTried = false;
  let wasOnline = page.state().online;
  let state: ConversationState;

  let session = newSession();

  function newSession(): Session {
    const scope: Scope = new Scope(clock, () => {
      if (session.scope === scope) checkIdentity();
      return scope.active;
    });
    const stream = new Stream();
    const outbox: Outbox = new Outbox({
      ports,
      api,
      store,
      scope,
      tab,
      host: { identity: obtainIdentity, accepted, over, unavailable: () => unavailable(), changed },
    });
    return { scope, outbox, stream, identity: null, live: null, opened: null, unread: 0, isLoadingOlder: false };
  }

  // Identity, shared by all tabs through storage

  /** Notices what other tabs did to the conversation: started, reset, or found it to be over. */
  function checkIdentity(): void {
    const stored = store.identity();
    if (session.identity && stored?.id !== session.identity.id) {
      // A reset takes the pending sends away. An end leaves them: each tab asks its Visitor about its own
      const drafts = session.outbox.takeDrafts();
      if (drafts.length) giveBack("revoked", drafts);
      replaceSession();
      adoptOrphans();
    }
    if (stored && !stopped) enter(stored);
  }

  function enter(identity: Identity): void {
    const isNew = session.identity?.id !== identity.id;
    const wasAccepted = session.identity?.accepted === true;
    session.identity = identity;
    if (isNew) {
      session.unread = store.seen(identity.id).unread;
      session.outbox.join(identity.id);
    }
    if (identity.accepted && !wasAccepted) {
      goLive();
      checkAvailability();
      pollUnread();
    }
    if (isNew) changed();
  }

  /** The identity to send under: the stored one, else a new one that every tab agrees on. */
  async function obtainIdentity(): Promise<Identity | Failure> {
    const { scope } = session;
    checkIdentity();
    if (session.identity) return session.identity;
    const failure = await scope.settle(tryStrangers());
    if (failure) return failure;
    const take = () => {
      if (!store.identity()) store.saveIdentity({ id: newId(""), secret: newId("", 32), accepted: false });
    };
    if (ports.exclusive) {
      await scope.settle(ports.exclusive(`es-webchat:${options.widgetKey}`, take));
    } else {
      take();
      await scope.sleep(SETTLE_MS);
    }
    checkIdentity();
    // Another tab may have reset it in the meantime
    return session.identity ?? obtainIdentity();
  }

  /**
   * A regenerated widget key must not end a conversation. If this key has no identity, one from another key may be of
   * this business: the API knows, as it finds a secret only within its business.
   */
  async function tryStrangers(): Promise<Failure | null> {
    if (strangersTried) return null;
    for (const stranger of store.strangers()) {
      const answer = await api.conversation(stranger.secret);
      if (answer.ok) {
        if (!store.identity()) store.adopt({ ...stranger, accepted: true });
        break;
      }
      if (["transient", "hidden", "update"].includes(answer.verdict)) return answer;
    }
    strangersTried = true;
    return null;
  }

  // The end of a conversation

  function replaceSession(): void {
    const old = session;
    session = newSession();
    old.opened?.close();
    old.scope.close();
    if (isOpen) openSession();
    changed();
  }

  /** The API ended the conversation. What was not sent goes back to the Visitor. */
  function endSession(reason: "expired" | "revoked"): void {
    const { outbox, stream, identity } = session;
    const wasShown = stream.loaded;
    const drafts = outbox.takeDrafts();
    if (identity) store.forget(identity.id);
    if (drafts.length || wasShown) giveBack(reason, drafts);
    replaceSession();
    adoptOrphans();
  }

  function giveBack(reason: "expired" | "revoked", drafts: string[]): void {
    ended = { reason, drafts: [...(ended?.drafts ?? []), ...drafts] };
  }

  /** The texts of a tab that closed or crashed before it could ask its Visitor. Its lease says when it had its chance. */
  function adoptOrphans(): void {
    cancelOrphans();
    const orphans = store.orphans().sort((a, b) => a.send.at - b.send.at);
    const due = orphans.filter(({ send }) => send.leaseUntil <= clock.now());
    for (const { conversation, send } of due) {
      store.removePending(conversation, send.id);
      if (send.submission.type === "text") giveBack("expired", [send.submission.text.body]);
    }
    if (due.length) changed();
    const waiting = orphans.filter(({ send }) => !due.some((other) => other.send === send));
    if (!waiting.length) return;
    const next = Math.min(...waiting.map(({ send }) => send.leaseUntil));
    cancelOrphans = life.after(next - clock.now(), adoptOrphans);
  }

  function over(failure: Failure): void {
    if (failure.verdict === "hidden" || failure.verdict === "update") {
      stopped = failure.verdict === "hidden" ? "hidden" : "outdated";
      session.opened?.close();
      session.opened = null;
      session.live = null;
      cancelUnread();
      session.outbox.halt(failure.code);
      return changed();
    }
    if (!session.scope.holds()) return;
    endSession(failure.verdict === "expired" ? "expired" : "revoked");
  }

  function reset(): void {
    checkIdentity();
    ended = null;
    if (session.identity) store.reset(session.identity);
    replaceSession();
    void revoke();
  }

  let cancelOrphans = () => {};
  let isRevoking = false;
  let wakeRevoke: (() => void) | null = null;
  /** Tells the API about resets until it knows of all of them. Each one names only its own old secret. */
  async function revoke(): Promise<void> {
    if (isRevoking) return wakeRevoke?.();
    isRevoking = true;
    const givenUp = new Set<string>();
    for (let failures = 0; ;) {
      const next = store.revocations().find(({ id }) => !givenUp.has(id));
      if (!next) break;
      const answer = await life.settle(api.revoke(next.secret));
      // An origin that lost its approval has no valid secrets left
      if (answer.ok || answer.code === "ORIGIN_NOT_ALLOWED") {
        store.revoked(next.id);
        failures = 0;
        continue;
      }
      isResetIncomplete = true;
      changed();
      if (answer.verdict !== "transient") {
        givenUp.add(next.id);
        continue;
      }
      const wait = Math.max(backoff(++failures, ports.random), answer.retryAfterMs);
      await new Promise<void>((resolve) => {
        wakeRevoke = resolve;
        life.after(wait, resolve);
      });
      wakeRevoke = null;
    }
    isRevoking = false;
    isResetIncomplete = givenUp.size > 0;
    changed();
  }

  // Open and minimised

  function openSession(): void {
    if (stopped || session.opened) return;
    session.opened = new Scope(clock, () => session.scope.holds());
    checkAvailability();
    if (session.identity) goLive();
    else void findConversation(session.opened);
  }

  /** On open: is there a conversation under an older widget key? */
  async function findConversation(opened: Scope): Promise<void> {
    if (!store.strangers().length) return;
    for (let failures = 1; ; failures++) {
      const failure = await opened.settle(tryStrangers());
      if (!failure) return checkIdentity();
      if (failure.verdict !== "transient") return over(failure);
      await opened.sleep(Math.max(backoff(failures, ports.random), failure.retryAfterMs));
    }
  }

  function goLive(): void {
    const { opened, identity, outbox, stream } = session;
    if (!opened || !identity || session.live || stopped) return;
    // A start without an answer is repeated by the outbox. Until then nobody knows if there is a conversation
    if (!identity.accepted && outbox.sends.some((send) => !send.accepted)) return;
    session.live = new Live({
      ports,
      api,
      secret: identity.secret,
      stream,
      scope: opened,
      host: {
        changed: (changes) => applied(changes ?? []),
        resumed(answer) {
          capabilities = { ...capabilities, canSend: answer.canSend, canUpload: answer.canUpload };
          if (!identity.accepted) store.saveIdentity({ ...identity, accepted: true });
          checkIdentity();
          stream.viewed ??= store.seen(identity.id).read;
          changed();
        },
        availability,
        over(failure) {
          // The API knows of no conversation: there was none, unless a first message was accepted just now
          if (failure.verdict !== "credential" || identity.accepted) return over(failure);
          session.live = null;
          if (session.identity?.accepted) goLive();
          changed();
        },
      },
    });
    session.live.start();
    changed();
  }

  function minimise(): void {
    if (!isOpen) return;
    isOpen = false;
    if (session.stream.loaded) shareUnread(session.stream.unread);
    session.opened?.close();
    session.opened = null;
    session.live = null;
    session.isLoadingOlder = false;
    pollUnread();
    changed();
  }

  /** Is the Visitor looking at the messages? */
  const isWatching = () => isOpen && page.state().visible;

  /** The Visitor has a message that the API accepted, or the chat got news. */
  function applied(changes: Change[]): void {
    const { stream, outbox, identity } = session;
    outbox.settle((send) => stream.has(send.id) || isOlder(send, stream));
    if (identity && stream.loaded) {
      const news = changes.flatMap(({ what }) =>
        what.kind === "created" && what.message.sender === "business" ? what.message.id : [],
      );
      shareUnread(stream.unread);
      if (news.length && !isWatching()) alertOnce(news[news.length - 1]!);
    }
    changed();
  }

  /** Accepted before the oldest message that is loaded: a retry of something that had arrived long ago. */
  const isOlder = ({ accepted: answer }: Outgoing, stream: Stream) => {
    const oldest = stream.messages[0];
    return Boolean(answer && oldest && stream.older && Date.parse(answer.acceptedAt) < Date.parse(oldest.createdAt));
  };

  function accepted(send: Outgoing): void {
    const { identity, stream, outbox } = session;
    if (!identity) return;
    if (!identity.accepted) store.saveIdentity({ ...identity, accepted: true });
    // A reaction is no message of its own: it shows up on the one it belongs to
    outbox.settle((other) => other === send && (send.submission.type === "reaction" || stream.has(send.id)));
    checkIdentity();
    applied([]);
  }

  // Unread messages while minimised

  function shareUnread(unread: number): void {
    const { identity } = session;
    session.unread = unread;
    if (!identity) return;
    const seen = store.seen(identity.id);
    const read = session.stream.viewed ?? seen.read;
    if (seen.unread !== unread || seen.read !== read) store.saveSeen(identity.id, { unread, read });
  }

  function alertOnce(messageId: string): void {
    const { identity } = session;
    if (!identity || store.seen(identity.id).alerted === messageId) return;
    const claim = () => {
      if (store.seen(identity.id).alerted === messageId) return false;
      store.saveSeen(identity.id, { alerted: messageId });
      return true;
    };
    void Promise.resolve(ports.exclusive ? ports.exclusive(`es-webchat:${identity.id}`, claim) : claim())
      .then((isMine) => isMine && options.onAlert?.())
      .catch((error: unknown) => console.error("[Web chat]", error));
  }

  let cancelUnread = () => {};
  /** Asks for the unread count every 30 seconds while the page is visible and the chat minimised: one tab for all. */
  function pollUnread(now = false): void {
    cancelUnread();
    const { identity, scope } = session;
    if (isOpen || stopped || !identity?.accepted || !page.state().visible || !page.state().online) return;
    const since = clock.now() - store.seen(identity.id).polledAt;
    const wait = now || since < 0 ? 0 : Math.max(UNREAD_MS - since, 0);
    cancelUnread = scope.after(wait, () => {
      if (!now && clock.now() - store.seen(identity.id).polledAt < UNREAD_MS) return pollUnread();
      store.saveSeen(identity.id, { polledAt: clock.now() });
      void askUnread(identity, scope);
    });
  }

  async function askUnread(identity: Identity, scope: Scope): Promise<void> {
    const answer = await scope.settle(api.unread(identity.secret));
    if (answer.ok && !isOpen) {
      const { lastMessageId } = answer.value;
      // With all messages here, we know better: the API may not have heard yet what the Visitor read
      const isComplete = lastMessageId !== null && session.stream.lastFor("visitor") === lastMessageId;
      const unreadCount = isComplete ? session.stream.unread : answer.value.unreadCount;
      const grew = unreadCount > session.unread;
      session.unread = unreadCount;
      store.saveSeen(identity.id, { unread: unreadCount });
      if (grew && lastMessageId) alertOnce(lastMessageId);
      changed();
    }
    if (!answer.ok && !["transient", "refused"].includes(answer.verdict)) return over(answer);
    pollUnread();
  }

  // Availability

  let cancelAvailability = () => {};
  function checkAvailability(): void {
    const { opened, identity } = session;
    if (!opened || stopped) return;
    cancelAvailability();
    void opened.settle(api.availability(identity?.accepted ? identity.secret : null)).then((answer) => {
      if (answer.ok) return availability(answer.value);
      if (!["transient", "refused"].includes(answer.verdict)) return over(answer);
      if (!isAvailable()) recheckAvailability(answer.retryAfterMs);
    });
  }

  function availability({ retryAfterMs, ...answer }: AvailabilityAnswer): void {
    capabilities = answer;
    if (!isAvailable()) recheckAvailability(retryAfterMs);
    changed();
  }

  function recheckAvailability(retryAfterMs = 0): void {
    cancelAvailability();
    if (!session.opened) return;
    cancelAvailability = session.opened.after(Math.max(AVAILABILITY_MS, retryAfterMs), () => {
      if (page.state().visible) checkAvailability();
      else recheckAvailability();
    });
  }

  function unavailable(): void {
    capabilities = { ...capabilities, canStart: false, canSend: false };
    recheckAvailability();
    changed();
  }

  const isAvailable = () => (session.identity?.accepted ? capabilities.canSend : capabilities.canStart);

  // The state

  const statusOf = (message: Message, index: number): ChatItem["status"] => {
    if (message.sender === "business") return null;
    const { read, delivered } = session.stream.receipts.business;
    if (index <= session.stream.indexOf(read)) return "read";
    return index <= session.stream.indexOf(delivered) ? "delivered" : "sent";
  };

  function readState(): ConversationState {
    const { stream, outbox, identity, live } = session;
    const items: ChatItem[] = stream.messages.map((message, index) => ({
      key: message.clientMessageId ?? message.id,
      id: message.id,
      sender: message.sender,
      createdAt: message.createdAt,
      status: statusOf(message, index),
      failure: null,
      canRetry: false,
      content: message.content,
      replyTo: message.replyTo,
      reactions: message.reactions,
    }));
    for (const send of outbox.sends) {
      const { submission } = send;
      if (stream.has(send.id)) continue;
      items.push({
        key: send.id,
        id: send.accepted?.messageId ?? null,
        sender: "visitor",
        createdAt: send.accepted?.acceptedAt || new Date(send.at).toISOString(),
        status: send.accepted ? "sent" : send.failure ? "failed" : "sending",
        failure: send.failure,
        canRetry: canRetry(send),
        content:
          submission.type === "text" ? { type: "text", text: submission.text.body } : { type: "outgoing", submission },
        replyTo: submission.type === "interactive" ? submission.reply_to : null,
        reactions: {},
      });
    }
    const hasConversation = identity?.accepted === true;
    return {
      phase: stopped ?? (hasConversation ? (stream.loaded ? "active" : "loading") : "welcome"),
      items,
      hasOlder: stream.older !== null,
      isLoadingOlder: session.isLoadingOlder,
      unreadCount: hasConversation ? (isOpen && stream.loaded ? stream.unread : session.unread) : 0,
      connection: live?.connection ?? null,
      isOnline: page.state().online,
      businessTyping: live?.businessTyping ?? false,
      isVerifying: outbox.verifying,
      limitedUntil: outbox.limitedUntil || null,
      isAvailable: isAvailable(),
      capabilities,
      ended,
      isResetIncomplete,
      isMemoryOnly: store.blocked,
    };
  }

  function changed(): void {
    if (!life.active) return;
    state = readState();
    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch (error) {
        console.error("[Web chat]", error);
      }
    }
  }

  // What happens around the chat

  const stopWatching = [
    ports.storage?.onChange(() => {
      const { identity } = session;
      checkIdentity();
      if (session.identity && session.identity.id === identity?.id) {
        const seen = store.seen(session.identity.id);
        session.unread = seen.unread;
        if (seen.read && session.stream.view(seen.read)) session.live?.tellPositions();
        session.outbox.look();
      }
      changed();
    }),
    page.onChange(() => {
      const { online, visible } = page.state();
      checkIdentity();
      if (online) {
        if (visible || !wasOnline) {
          session.outbox.look();
          session.outbox.resume();
          if (store.revocations().length) void revoke();
        }
        pollUnread(visible);
      }
      wasOnline = online;
      if (visible && isOpen && !isAvailable()) checkAvailability();
      session.live?.pageChanged();
      changed();
    }),
    page.onLeave(() => session.outbox.release()),
  ];

  store.tidy();
  state = readState();
  checkIdentity();
  adoptOrphans();
  session.outbox.resume();
  if (store.revocations().length) void revoke();

  const send = (content: string | Submission): string | null => {
    const submission: Submission =
      typeof content === "string" ? { type: "text", text: { body: content.trim() } } : content;
    if (submission.type === "text" && !submission.text.body.trim()) return null;
    if (stopped) return null;
    checkIdentity();
    // Only a text starts a conversation
    if (submission.type !== "text" && !session.identity?.accepted) return null;
    if (ended) {
      if (submission.type === "text") ended = { ...ended, drafts: [...ended.drafts, submission.text.body] };
      changed();
      return null;
    }
    session.live?.typing(false);
    const id = newId("cmsg_");
    session.outbox.add(id, submission, session.identity?.accepted ? page.current() : firstContact);
    changed();
    return id;
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open() {
      if (isOpen) return;
      isOpen = true;
      cancelUnread();
      checkIdentity();
      session.outbox.resume();
      openSession();
      changed();
    },
    minimise,
    send,
    retry(key) {
      if (!stopped) session.outbox.retry(key);
    },
    discard: (key) => session.outbox.discard(key),
    confirmNewChat() {
      const drafts = ended?.drafts ?? [];
      ended = null;
      for (const draft of drafts) send(draft);
      changed();
    },
    declineNewChat() {
      ended = null;
      changed();
    },
    reset,
    markViewed(id) {
      const { stream } = session;
      if (!isWatching() || !stream.view(id)) return;
      shareUnread(stream.unread);
      session.live?.tellPositions();
      changed();
    },
    typing: (active) => session.live?.typing(active),
    async loadOlder() {
      const { opened, stream, identity, live } = session;
      const cursor = stream.older;
      if (!opened || !identity || !cursor || session.isLoadingOlder) return;
      session.isLoadingOlder = true;
      changed();
      const answer = await opened.settle(api.history(identity.secret, cursor));
      session.isLoadingOlder = false;
      // The history may have been loaded anew in the meantime
      if (answer.ok && stream.older === cursor) stream.addOlder(answer.value);
      else if (!answer.ok && answer.verdict === "cursor") live?.reload();
      else if (!answer.ok && !["transient", "refused"].includes(answer.verdict)) return over(answer);
      applied([]);
    },
    checkAvailability,
    destroy() {
      session.outbox.release();
      for (const stop of stopWatching) stop?.();
      session.opened?.close();
      session.scope.close();
      life.close();
      listeners.clear();
    },
  };
};
