/**
 * The conversation of one Visitor with one business: everything behind the screen.
 *
 * `createConversation(options)` gives a state to read, a subscription, and what a Visitor can do. The chat draws the
 * state and calls the actions; it needs to know nothing about secrets, tabs, retries, cursors or sockets.
 */
import type { AvailabilityAnswer, Failure, Submission } from "../contract/visitor";
import { OVER } from "../contract/visitor";
import { visitorApi } from "../contract/visitor-api";
import { backoff } from "./backoff";
import { LAST_WORDS_MS, Line } from "./line";
import type { Connection } from "./live";
import { Live } from "./live";
import type { Capabilities, Change, Content, Message, Side } from "./message";
import type { Outgoing } from "./outbox";
import { canRetry, Outbox, textOf } from "./outbox";
import type { Ports } from "./ports";
import { Pause, Scope } from "./scope";
import type { End, Identity, Seen } from "./store";
import { leaseLeft, Store } from "./store";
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
  senderName?: string;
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
  /** Goes up with each "Start new chat", of any tab: nothing that was typed before it stays. */
  resetCount: number;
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
  /** What this browser calls the conversation, from the first send on. True at this moment, as `secret`. */
  id(): string | null;
  /**
   * For requests about files: the secret of the accepted conversation, or null. True at this moment, also when another
   * tab reset or started one just now. A change is announced to the subscribers, without the secret. It belongs into the
   * `Authorization` header and nowhere else.
   */
  secret(): string | null;
  /**
   * A request about files was refused. If that means that the conversation or Web chat is over, it ends here just as if
   * the engine had been told, also while minimised. If the chat takes nothing now, it says so as after a refused text.
   * Anything else changes nothing.
   *
   * @param secret the one of that request: a late answer about an older conversation does not end this one
   */
  reportFailure(failure: Failure, secret: string): void;
  destroy(): void;
}

export interface ConversationOptions {
  apiBase: string;
  widgetKey: string;
  /** `readScope` of the public settings: keeps the conversation when the business gets a new widget key. */
  scope?: string | null;
  ports: Ports;
  /** Something new from the business while nobody looks, in at most one tab: the moment for a sound. */
  onAlert?: () => void;
}

const UNREAD_MS = 30_000;
const AVAILABILITY_MS = 60_000;
/** Between two looks at the page, at least this long passes before the unread count is asked for again. */
const UNREAD_PAUSE_MS = 5000;
/** How long the other tabs believe that the Visitor looks at the chat in one of them. Renewed after half of it. */
const WATCHED_MS = 60_000;
/** Long enough for the storage of two tabs that write at the same moment to agree on the last word. */
const SETTLE_MS = 100;
/** Until every tab that is awake heard of what one of them wrote. */
const OWNER_MS = 300;
/** A storage event of another tab is here by then, also after the browser froze this one. */
const EVENT_MS = 1000;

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
  /** The socket: outlives a minimise for a moment. */
  line: Line;
  /** null until the first send. */
  identity: Identity | null;
  live: Live | null;
  /** From open to minimise. */
  opened: Scope | null;
  /** Last answer of GET /unread, of this tab or another one. */
  unread: number;
  /** The API said here that the conversation exists. */
  isConfirmed: boolean;
}

const ALL: Capabilities = { canStart: true, canSend: true, canUpload: false, canReact: false, canSubmitCsat: false };

export const createConversation = (options: ConversationOptions): Conversation => {
  const { ports } = options;
  const { clock, page } = ports;
  const api = visitorApi({ ...options, fetch: ports.fetch, clock });
  const store = new Store(
    ports.storage,
    { scope: options.scope ?? null, widgetKey: options.widgetKey },
    options.apiBase,
  );
  const newId = (prefix: string, bytes = 16) => prefix + base64url(ports.randomBytes(bytes));
  const tab = newId("");
  const firstContact = page.firstContact();

  const listeners = new Set<(state: ConversationState) => void>();
  /** Until the page goes away. */
  const life = new Scope(clock);
  let isOpen = false;
  /** Why Web chat is over for this page. */
  let stopped: Failure | null = null;
  let ended: ConversationState["ended"] = null;
  let capabilities: Capabilities = ALL;
  let isResetIncomplete = false;
  let resetCount = 0;
  /** The API ended this conversation, and it did not say why. */
  let revokedId: string | undefined;
  /** Identities under other widget keys were tried, and none is of this business. */
  let strangersTried = false;
  /** Our word about the identity may not be the last one yet: nothing goes out under it. */
  let isSettling = false;
  /** The API asked for patience with these until then. */
  let unreadNotBefore = 0;
  let availabilityNotBefore = 0;
  /** The time to look again came while nobody saw the page. */
  let isAvailabilityDue = false;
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
      host: { identity: obtainIdentity, accepted, over, unavailable, missing: lookFor, changed },
    });
    return {
      scope,
      outbox,
      stream,
      line: new Line({ ports, stream, scope, over }),
      identity: null,
      live: null,
      opened: null,
      unread: 0,
      isConfirmed: false,
    };
  }

  // Identity, shared by all tabs through storage

  /**
   * Notices what other tabs did to the conversation: started, reset, or found it to be over.
   *
   * @param heard what the API told this tab, should the word of the other one be gone by now
   */
  function checkIdentity(heard: End | null = null): void {
    const stored = store.identity(session.identity?.id);
    if (session.identity && stored?.id !== session.identity.id) {
      // A reset takes along what was not sent. After an end, or when the website cleared its storage, we ask the Visitor
      const isReset = store.isBeingRevoked(session.identity.id);
      const reason = store.endOf(session.identity.id) ?? heard;
      const isNews = reason !== null && wasShown();
      const { drafts, missing } = session.outbox.takeDrafts();
      // Its read state may be back: we wrote it after it was removed, and before we heard of the end
      store.forgetSeen(session.identity.id);
      // A tab that slept hears of a reset when nothing is left of it. Then nothing says why the conversation is gone
      if (isReset || !reason) {
        ended = null;
        resetCount++;
      }
      if ((drafts.length || isNews) && !isReset) giveBack(reason ?? "revoked", drafts);
      if (!isReset) lookFor(missing);
      replaceSession();
      adoptOrphans();
    }
    if (stored && !stopped && !isSettling) enter(stored);
  }

  function enter(identity: Identity): void {
    const isNew = session.identity?.id !== identity.id;
    const wasAccepted = session.identity?.accepted === true;
    session.identity = identity;
    if (isNew) {
      session.unread = store.seen(identity.id).unread;
      session.outbox.join(identity.id);
    }
    if (isNew) watch();
    if (identity.accepted && !wasAccepted) {
      goLive();
      checkAvailability();
      pollUnread();
    } else if (!isNew) return;
    changed();
  }

  /** Decides about the identity while no other tab does. Without locks: until all of them agree on the last word. */
  async function decide(task: () => void): Promise<void> {
    if (ports.exclusive) return ports.exclusive("es-webchat:identity", task);
    isSettling = true;
    task();
    await life.sleep(SETTLE_MS);
    isSettling = false;
  }

  /** The identity to send under: the stored one, else a new one that every tab agrees on. */
  async function obtainIdentity(): Promise<Identity | Failure> {
    const { scope } = session;
    // More than once when another tab resets it in the meantime
    for (;;) {
      checkIdentity();
      if (stopped) return stopped;
      if (session.identity) return session.identity;
      const failure = await scope.settle(tryStrangers());
      if (failure) return failure;
      const take = () => {
        if (stopped || !scope.holds() || store.identity()) return;
        store.saveIdentity({ id: newId(""), secret: newId("", 32), accepted: false });
      };
      await scope.settle(decide(take));
    }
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
        await decide(() => store.adopt(stranger));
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

  /**
   * The Visitor had the conversation in front of them, so its end is news. Not if the API says at the first question
   * after opening that it is over: then nothing of it was on the screen.
   */
  function wasShown(): boolean {
    const { stream, outbox, isConfirmed } = session;
    return stream.loaded || (isOpen && isConfirmed) || outbox.sends.some((send) => send.accepted);
  }

  /** The API ended the conversation. What was not sent goes back to the Visitor. */
  function endSession(reason: "expired" | "revoked"): void {
    const { outbox, identity } = session;
    const isNews = wasShown();
    const { drafts } = outbox.takeDrafts();
    if (identity) {
      if (reason === "revoked") revokedId = identity.id;
      store.end(identity.id, reason);
      life.after(OWNER_MS, () => store.forgetEnd(identity.id));
    }
    if (drafts.length || isNews) giveBack(reason, drafts);
    replaceSession();
    adoptOrphans();
  }

  function giveBack(reason: "expired" | "revoked", drafts: string[]): void {
    ended = { reason, drafts: [...(ended?.drafts ?? []), ...drafts] };
  }

  /** Texts that disappeared from storage, by the ID of their send. */
  const missing = new Map<string, string[]>();
  /**
   * If another tab sent these, offered them to the Visitor or reset the chat, its storage event is on the way. If none
   * comes, the website cleared the storage: the Visitor gets the texts back.
   */
  function lookFor(sends: Outgoing[]): void {
    if (!sends.length) return;
    for (const { id, submission } of sends) missing.set(id, textOf(submission));
    life.after(EVENT_MS, () => {
      const lost = sends.flatMap(({ id }) => missing.get(id) ?? []);
      for (const { id } of sends) missing.delete(id);
      if (!lost.length) return;
      giveBack("revoked", lost);
      changed();
    });
  }

  /** The texts of a tab that closed or crashed before it could ask its Visitor. Its lease says when it had its chance. */
  function adoptOrphans(): void {
    cancelOrphans();
    const leases = store.orphans().map(({ send }) => leaseLeft(send, clock.now()));
    if (!leases.length) return;
    // A tab that lives takes its own back as soon as it hears of the end
    const wait = Math.max(Math.min(...leases), OWNER_MS);
    const take = () => {
      takeOrphans();
      adoptOrphans();
    };
    // The others wait for the same moment: only one of them asks its Visitor
    cancelOrphans = ports.exclusive
      ? life.after(wait, () => void ports.exclusive!("es-webchat:orphans", take))
      : life.after(wait + ports.random() * EVENT_MS, take);
  }

  function takeOrphans(): void {
    if (!life.active) return;
    const orphans = store.orphans().filter(({ send }) => !leaseLeft(send, clock.now()));
    for (const { conversation, send } of orphans.sort((a, b) => a.send.at - b.send.at)) {
      store.removePending(conversation, send.id);
      giveBack("expired", textOf(send.submission));
    }
    if (orphans.length) changed();
  }

  function over(failure: Failure): void {
    if (failure.verdict === "hidden" || failure.verdict === "update") {
      stopped = failure;
      watch();
      session.opened?.close();
      session.opened = null;
      session.live = null;
      session.line.close();
      cancelUnread();
      session.outbox.halt(failure.code);
      return changed();
    }
    const { scope } = session;
    // Another tab may have noticed first. A reset in another tab is a revocation too, and no news
    checkIdentity(failure.verdict === "expired" ? "expired" : null);
    if (scope.active) endSession(failure.verdict === "expired" ? "expired" : "revoked");
  }

  function reset(): void {
    const held = session.identity;
    checkIdentity();
    // The website cleared its storage, and what is left of the conversation is on this screen
    if (held && held.id !== session.identity?.id && !store.isBeingRevoked(held.id)) {
      store.revokeLater(held.id, held.secret);
    }
    missing.clear();
    ended = null;
    resetCount++;
    store.reset(session.identity?.id);
    replaceSession();
    void revoke();
  }

  let cancelOrphans = () => {};
  let isRevoking = false;
  const revokeRetry = new Pause(life);
  /** Tells the API about resets until it knows of all of them. Each one names only its own old secret. */
  async function revoke(): Promise<void> {
    if (isRevoking) return;
    isRevoking = true;
    const givenUp = new Set<string>();
    for (let failures = 0; ;) {
      const next = store.revocations().find(({ id }) => !givenUp.has(id));
      if (!next) break;
      const answer = await life.settle(api.revoke(next.secret));
      // An origin that lost its approval has no valid secrets left
      if (answer.ok || answer.code === "ORIGIN_NOT_ALLOWED") {
        // Under the lock: the identity of the next conversation may be stored by now, and we must not take it for this one
        await decide(() => store.revoked(next.id));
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
      await revokeRetry.sleep(wait, answer.retryAfterMs);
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
      line: session.line,
      scope: opened,
      host: {
        changed: (changes) => applied(changes ?? []),
        resumed(answer) {
          session.isConfirmed = true;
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
    session.line.leave();
    const { identity, scope, stream } = session;
    // The API confirms the last receipts until the socket closes: only what is untold then is counted as read by us
    if (identity && stream.loaded) {
      scope.after(LAST_WORDS_MS, () => {
        if (!isOpen) store.saveSeen(identity.id, { untold: stream.readUntold });
      });
    }
    stream.isLoadingOlder = false;
    watch();
    pollUnread();
    changed();
  }

  /** Is the Visitor looking at the messages? */
  const isWatching = () => isOpen && !stopped && page.state().visible;

  let cancelWatch = () => {};
  /** Tells the other tabs whether the Visitor looks at the messages here: then they make no sound. */
  function watch(): void {
    cancelWatch();
    const { identity, scope } = session;
    if (!identity) return;
    const { watcher, watchedUntil } = store.seen(identity.id);
    if (isWatching()) {
      const until = clock.now() + WATCHED_MS;
      if (watchedUntil <= until - WATCHED_MS / 2 || watchedUntil > until) {
        store.saveSeen(identity.id, { watcher: tab, watchedUntil: until });
      }
      cancelWatch = scope.after(WATCHED_MS / 2, watch);
    } else if (watcher === tab) {
      store.saveSeen(identity.id, { watcher: null, watchedUntil: 0 });
    }
  }
  const isWatched = ({ watchedUntil }: Seen) => watchedUntil > clock.now() && watchedUntil <= clock.now() + WATCHED_MS;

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
    session.isConfirmed = true;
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
    const { stream } = session;
    const seen = store.seen(identity.id);
    const news: Partial<Seen> = {
      unread,
      read: stream.viewed ?? seen.read,
      last: stream.messages[stream.messages.length - 1]?.id ?? null,
      untold: stream.readUntold,
    };
    const isNews = (Object.keys(news) as (keyof Seen)[]).some((key) => news[key] !== seen[key]);
    if (isNews) store.saveSeen(identity.id, news);
  }

  function alertOnce(messageId: string): void {
    const { identity } = session;
    const isDone = (seen: Seen) => seen.alerted === messageId || isWatched(seen);
    if (!identity || isDone(store.seen(identity.id))) return;
    const claim = () => {
      if (isDone(store.seen(identity.id))) return false;
      store.saveSeen(identity.id, { alerted: messageId });
      return true;
    };
    void Promise.resolve(ports.exclusive ? ports.exclusive(`es-webchat:${identity.id}`, claim) : claim())
      .then((isMine) => isMine && options.onAlert?.())
      .catch((error: unknown) => console.error("[Web chat]", error));
  }

  let cancelUnread = () => {};
  /**
   * Asks for the unread count every 30 seconds while the page is visible and the chat minimised: one tab for all.
   *
   * @param now somebody looks at the page again
   */
  function pollUnread(now = false): void {
    cancelUnread();
    const { identity, scope } = session;
    if (isOpen || stopped || !identity?.accepted || !page.state().visible || !page.state().online) return;
    const rest = () => {
      const since = clock.now() - store.seen(identity.id).polledAt;
      // Asked in the future: the clock was set back
      return since < 0 ? 0 : (now ? UNREAD_PAUSE_MS : UNREAD_MS) - since;
    };
    cancelUnread = scope.after(Math.max(rest(), unreadNotBefore - clock.now()), () => {
      if (rest() > 0) return pollUnread();
      store.saveSeen(identity.id, { polledAt: clock.now() });
      void askUnread(identity, scope);
    });
  }

  async function askUnread(identity: Identity, scope: Scope): Promise<void> {
    const before = store.seen(identity.id);
    const answer = await scope.settle(api.unread(identity.secret));
    if (answer.ok && !isOpen) {
      const { lastMessageId, unreadCount: inAll } = answer.value;
      const seen = store.seen(identity.id);
      if (
        seen.last !== before.last ||
        seen.read !== before.read ||
        seen.unread !== before.unread ||
        seen.polledAt !== before.polledAt
      )
        return pollUnread();
      // The API may not have heard yet what the Visitor read here. Without a new message, this browser knows better.
      // With one, there is at least that
      const unreadCount = Math.min(inAll, lastMessageId === seen.last ? seen.unread : Math.max(inAll - seen.untold, 1));
      const grew = unreadCount > session.unread;
      session.unread = unreadCount;
      store.saveSeen(identity.id, { unread: unreadCount, last: lastMessageId, untold: inAll - unreadCount });
      if (grew && lastMessageId) alertOnce(lastMessageId);
      changed();
    }
    if (!answer.ok && OVER.has(answer.verdict)) return over(answer);
    if (!answer.ok) unreadNotBefore = answer.retryAfterMs && clock.now() + answer.retryAfterMs;
    pollUnread();
  }

  // Availability

  let availabilityVersion = 0;
  let cancelAvailability = () => {};
  function checkAvailability(): void {
    const { opened, identity } = session;
    if (!opened || stopped) return;
    cancelAvailability();
    const version = ++availabilityVersion;
    void opened.settle(api.availability(identity?.accepted ? identity.secret : null)).then((answer) => {
      if (version !== availabilityVersion || opened !== session.opened) return;
      if (answer.ok) return availability(answer.value);
      if (OVER.has(answer.verdict)) return over(answer);
      if (!isAvailable()) recheckAvailability(answer.retryAfterMs);
    });
  }

  function availability({ retryAfterMs, ...answer }: AvailabilityAnswer): void {
    availabilityVersion++;
    cancelAvailability();
    capabilities = answer;
    if (!isAvailable()) recheckAvailability(retryAfterMs);
    changed();
  }

  function recheckAvailability(retryAfterMs = 0): void {
    cancelAvailability();
    isAvailabilityDue = false;
    availabilityNotBefore = clock.now() + retryAfterMs;
    if (!session.opened) return;
    cancelAvailability = session.opened.after(Math.max(AVAILABILITY_MS, retryAfterMs), () => {
      if (page.state().visible) checkAvailability();
      else isAvailabilityDue = true;
    });
  }

  function unavailable(): Capabilities {
    availabilityVersion++;
    capabilities = { ...capabilities, canStart: false, canSend: false };
    recheckAvailability();
    changed();
    return capabilities;
  }

  const isAvailable = () => (session.identity?.accepted ? capabilities.canSend : capabilities.canStart);

  // The state

  function readState(): ConversationState {
    const { stream, outbox, identity, live } = session;
    const read = stream.indexOf(stream.receipts.business.read);
    const delivered = stream.indexOf(stream.receipts.business.delivered);
    const statusOf = ({ sender }: Message, index: number): ChatItem["status"] => {
      if (sender === "business") return null;
      return index <= read ? "read" : index <= delivered ? "delivered" : "sent";
    };
    const items: ChatItem[] = stream.messages.map((message, index) => ({
      key: message.clientMessageId ?? message.id,
      id: message.id,
      sender: message.sender,
      senderName: message.senderName,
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
    const phase = () => {
      if (stopped) return stopped.verdict === "hidden" ? "hidden" : "outdated";
      if (!hasConversation) return "welcome";
      return stream.loaded ? "active" : "loading";
    };
    return {
      phase: phase(),
      items,
      hasOlder: stream.older !== null,
      isLoadingOlder: stream.isLoadingOlder,
      unreadCount: hasConversation ? (isOpen && stream.loaded ? stream.unread : session.unread) : 0,
      connection: live?.connection ?? null,
      isOnline: page.state().online,
      businessTyping: live?.businessTyping ?? false,
      isVerifying: outbox.verifying,
      limitedUntil: outbox.limitedUntil || null,
      isAvailable: isAvailable(),
      capabilities,
      ended,
      resetCount,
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
    ports.storage?.onChange((key) => {
      const { identity } = session;
      checkIdentity();
      // It was a reset in another tab, and the API told us before storage did
      if (revokedId && key?.includes("revoke:") && key.endsWith(revokedId)) {
        revokedId = undefined;
        ended = null;
        resetCount++;
      }
      if (session.identity && session.identity.id === identity?.id) {
        const seen = store.seen(session.identity.id);
        session.unread = seen.unread;
        if (seen.read && session.stream.view(seen.read)) session.line.tell();
      }
      session.outbox.look();
      // Last, as only by now we noticed that it is gone
      if (key && store.isPending(key)) missing.delete(key.split(":").pop()!);
      watch();
      changed();
    }),
    page.onChange(() => {
      const { online, visible } = page.state();
      const isBackOnline = online && !wasOnline;
      wasOnline = online;
      checkIdentity();
      watch();
      if (online && (visible || isBackOnline)) {
        session.outbox.look();
        session.outbox.resume(isBackOnline);
      }
      if (isBackOnline) {
        revokeRetry.wake();
        if (store.revocations().length) void revoke();
        if (clock.now() >= availabilityNotBefore) isAvailabilityDue = true;
      }
      pollUnread(true);
      if (visible && isOpen && isAvailabilityDue && !isAvailable()) checkAvailability();
      session.live?.pageChanged();
      changed();
    }),
    page.onLeave(leave),
  ];

  /** The other tabs need not wait for this one. */
  function leave(): void {
    session.outbox.release();
    const { identity } = session;
    if (identity && store.seen(identity.id).watcher === tab)
      store.saveSeen(identity.id, { watcher: null, watchedUntil: 0 });
  }

  store.tidy(clock.now());
  state = readState();
  checkIdentity();
  adoptOrphans();
  session.outbox.look();
  session.outbox.resume();
  const resumeRevocations = () => {
    if (store.revocations().length) void revoke();
  };
  resumeRevocations();
  // Of a tab that crashed just now: what it wrote last takes a moment to be seen
  life.after(EVENT_MS, resumeRevocations);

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
    session.outbox.add(id, submission, { ...page.current(), ...(!session.identity?.accepted && firstContact) });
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
      watch();
      changed();
    },
    minimise,
    send,
    retry(key) {
      if (!stopped) session.outbox.retry(key);
    },
    discard: (key) => session.outbox.discard(key),
    confirmNewChat() {
      // Nothing is sent any more: the texts stay where the Visitor can copy them
      if (stopped) return;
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
      session.line.tell();
      changed();
    },
    typing: (active) => session.live?.typing(active),
    async loadOlder() {
      const { opened, stream, identity, live } = session;
      let cursor = stream.older;
      if (!opened || !identity || !cursor || stream.isLoadingOlder) return;
      stream.isLoadingOlder = true;
      changed();
      for (;;) {
        const answer = await opened.settle(api.history(identity.secret, cursor));
        if (!answer.ok) {
          stream.isLoadingOlder = false;
          if (answer.verdict === "cursor") live?.reload();
          else if (OVER.has(answer.verdict)) return over(answer);
          break;
        }
        // The history may have been loaded anew in the meantime.
        if (stream.older !== cursor) break;
        const count = stream.messages.length;
        stream.addOlder(answer.value);
        // Replay can already have supplied entire pages. Continue until something older appears.
        if (stream.messages.length > count || !stream.older || stream.older === cursor) break;
        cursor = stream.older;
      }
      stream.isLoadingOlder = false;
      applied([]);
    },
    checkAvailability,
    id() {
      checkIdentity();
      return session.identity?.id ?? null;
    },
    secret() {
      checkIdentity();
      return !stopped && session.identity?.accepted ? session.identity.secret : null;
    },
    reportFailure(failure, secret) {
      checkIdentity();
      if (stopped) return;
      // The website or this version is refused as such. The others are about one conversation
      const isAboutUs = session.identity?.secret === secret;
      if (isAboutUs && failure.verdict === "unavailable") return unavailable();
      if (!OVER.has(failure.verdict)) return;
      if (isAboutUs || failure.verdict === "hidden" || failure.verdict === "update") over(failure);
    },
    destroy() {
      leave();
      for (const stop of stopWatching) stop?.();
      session.opened?.close();
      session.scope.close();
      life.close();
      listeners.clear();
    },
  };
};
