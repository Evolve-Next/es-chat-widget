import type { AvailabilityAnswer, ConversationAnswer, Failure } from "../contract/visitor";
import { OVER } from "../contract/visitor";
import type { VisitorApi } from "../contract/visitor-api";
import { backoff } from "./backoff";
import type { Line, Listener } from "./line";
import type { Change } from "./message";
import type { Ports } from "./ports";
import type { Scope } from "./scope";
import { Pause } from "./scope";
import type { Stream } from "./stream";

/**
 * - `connecting` — for less than three seconds
 * - `live` — messages arrive over the socket
 * - `polling` — no socket, but messages arrive by asking for them
 * - `reconnecting` — the chat may be out of date
 */
export type Connection = "connecting" | "live" | "polling" | "reconnecting";

export interface LiveHost {
  /** The state changed. `changes` are the newly applied ones. */
  changed(changes?: Change[]): void;
  resumed(conversation: ConversationAnswer): void;
  availability(answer: AvailabilityAnswer): void;
  /** The conversation is over, or Web chat is. The host closes the scope. */
  over(failure: Failure): void;
}

const POLL_MS = 5000;
const NOTICE_MS = 3000;
/** A connection that lived this long counts as a success: the next one that breaks is replaced quickly again. */
const HELD_MS = 30_000;
const TYPING_IDLE_MS = 5000;
const TYPING_EXPIRES_MS = 8000;

/**
 * Keeps an open chat up to date, from open to minimise: GET /conversation, the history, the events after it, then live
 * events over a socket (`Line`), or the events every five seconds while there is no socket.
 */
export class Live implements Listener {
  connection: Connection = "connecting";
  businessTyping = false;

  private _ports: Ports;
  private _api: VisitorApi;
  private _secret: string;
  private _stream: Stream;
  private _line: Line;
  private _scope: Scope;
  private _host: LiveHost;

  private _resumed = false;
  /** Ask for events even if we heard of none: at the start, and when polling. */
  private _ask = true;
  private _syncing = false;
  private _retry: Pause;
  /** Until the page is online or seen again. */
  private _page: Pause;
  private _wasOnline: boolean;
  private _wasVisible: boolean;

  private _socketFailures = 0;
  /** While a new connection waits for its time. */
  private _cancelReconnect: (() => void) | null = null;
  /**
   * The API asked for patience until then. `Infinity`: another tab took the place of this one, so that connecting again
   * would take it from a third one, and so on. Until the Visitor comes back, this tab asks for the events.
   */
  private _notBefore = 0;
  private _cancelHeld = () => {};
  private _pollPlanned = false;
  private _cancelPoll = () => {};
  private _cancelNotice = () => {};

  private _cancelTypingIdle = () => {};
  private _cancelBusinessTyping = () => {};

  constructor(options: {
    ports: Ports;
    api: VisitorApi;
    secret: string;
    stream: Stream;
    line: Line;
    scope: Scope;
    host: LiveHost;
  }) {
    this._ports = options.ports;
    this._api = options.api;
    this._secret = options.secret;
    this._stream = options.stream;
    this._line = options.line;
    this._scope = options.scope;
    this._host = options.host;
    this._retry = new Pause(this._scope);
    this._page = new Pause(this._scope);
    const { online, visible } = this._ports.page.state();
    this._wasOnline = online;
    this._wasVisible = visible;
  }

  start(): void {
    this._noticeLater();
    this._line.takeBack(this);
    void this._sync();
  }

  /**
   * The page became visible or hidden, went online or offline. Only a connection that returned ends the wait before a
   * retry: somebody who looks away and back would ask more often than the API can bear.
   */
  pageChanged(): void {
    const { visible, online } = this._ports.page.state();
    const isBackOnline = online && !this._wasOnline;
    const isSeenAgain = visible && !this._wasVisible;
    this._wasOnline = online;
    this._wasVisible = visible;
    if (visible) this._line.tell();
    else this.typing(false);
    const isBack = isSeenAgain && this._notBefore === Infinity;
    if (isBack) {
      this._notBefore = 0;
      this._cancelReconnect = null;
    }
    if (!online) return;
    this._page.wake();
    if (isBackOnline) this._retry.wake();
    if ((isBackOnline || isBack) && this._resumed) this._reconnectIn(this._notBefore - this._ports.clock.now());
    if (this._resumed && this._socketFailures && !this._pollPlanned) this._poll();
  }

  /** Called on each input with true, and with false when the field is empty, sent or closed. */
  typing(active: boolean): void {
    this._cancelTypingIdle();
    this._line.type(active);
    if (active) this._cancelTypingIdle = this._scope.after(TYPING_IDLE_MS, () => this.typing(false));
  }

  /** History can no longer be continued: start over with the latest page. */
  reload(): void {
    this._stream.loaded = false;
    this._resumed = false;
    this._ask = true;
    this._retry.wake();
    void this._sync();
  }

  // Synchronisation over HTTP

  private async _sync(): Promise<void> {
    if (this._syncing) return;
    this._syncing = true;
    for (let failures = 0, reloads = 0; this._incomplete;) {
      const before = this._progress;
      const failure = await this._step();
      if (failure && OVER.has(failure.verdict)) return this._host.over(failure);
      if (failure?.verdict === "cursor") {
        this._stream.loaded = false;
        this._resumed = false;
        this._ask = true;
      }
      // Nothing new, although we know of more: the event is on its way, or something is wrong. Do not hurry
      const stuck = !failure && this._incomplete && this._progress === before;
      if (!failure && !stuck) {
        if (!this._ask) reloads = 0;
        failures = reloads;
        continue;
      }
      failures++;
      if (failure?.verdict === "cursor") reloads++;
      if (failure?.verdict === "cursor" && failures === 1) continue;
      if (failure && this.connection === "polling") this._setConnection("reconnecting");
      const slowest = this._socketFailures && !this._line.isReady ? POLL_MS : 0;
      const atLeast = failure?.retryAfterMs ?? 0;
      await this._retry.sleep(Math.max(backoff(failures, this._ports.random), atLeast, slowest), atLeast);
    }
    this._syncing = false;
    this._line.tell();
    this._pollLater();
  }

  private get _incomplete(): boolean {
    return !this._resumed || !this._stream.loaded || this._ask || this._stream.behind;
  }

  private get _progress(): string {
    return [this._resumed, this._stream.loaded, this._stream.checkpoint, this._stream.sequence].join();
  }

  /** The next request that is missing, in the order of the contract. */
  private async _step(): Promise<Failure | null> {
    const stream = this._stream;
    // GET /events tells the API that somebody looks at the chat, so a hidden page catches up when it is seen again
    const isSeen = () => !this._resumed || !stream.loaded || this._ports.page.state().visible;
    while (!this._ports.page.state().online || !isSeen()) await this._page.sleep(Infinity);

    if (!this._resumed) {
      const answer = await this._scope.settle(this._api.conversation(this._secret));
      if (!answer.ok) return answer;
      this._resumed = true;
      if (!stream.loaded) stream.begin(answer.value);
      this._host.resumed(answer.value);
      if (!this._cancelReconnect) this._connect();
      return null;
    }
    if (!stream.loaded) {
      const answer = await this._scope.settle(this._api.history(this._secret));
      if (!answer.ok) return answer;
      stream.load(answer.value);
      this._line.tell();
      this._host.changed();
      return null;
    }
    const answer = await this._scope.settle(this._api.events(this._secret, stream.checkpoint ?? ""));
    if (!answer.ok) return answer;
    const changes = stream.receivePage(answer.value);
    if (!changes) return { ok: false, verdict: "cursor", code: "GAP", retryAfterMs: 0, siteKey: null };
    this._ask = answer.value.hasMore;
    if (!this._line.isReady && this._socketFailures) this._setConnection("polling");
    this._host.changed(changes);
    return null;
  }

  // Without a socket

  private _pollLater(): void {
    if (this._pollPlanned || !this._socketFailures || this._line.isReady) return;
    this._pollPlanned = true;
    const cancel = this._scope.after(POLL_MS, () => {
      this._pollPlanned = false;
      this._poll();
    });
    this._cancelPoll = () => {
      this._pollPlanned = false;
      cancel();
    };
  }

  /** A page that nobody sees asks for nothing. It asks when it is seen again. */
  private _poll(): void {
    if (this._line.isReady || !this._ports.page.state().visible) return;
    this._cancelPoll();
    this._ask = true;
    void this._sync();
  }

  // The socket

  private _connect(): void {
    if (!this._scope.active || !this._ports.page.state().online) return;
    this._cancelReconnect?.();
    this._cancelReconnect = null;
    this._line.connect(this._secret, this);
  }

  private _reconnectIn(ms: number): void {
    this._cancelReconnect?.();
    this._cancelReconnect = null;
    if (ms <= 0) return this._connect();
    const wait = (run: () => void) => (ms === Infinity ? () => {} : this._scope.after(ms, run));
    this._cancelReconnect = wait(() => {
      this._cancelReconnect = null;
      this._connect();
    });
  }

  lost(retryAfterMs: number, isReplaced: boolean): void {
    this._cancelTypingIdle();
    this._cancelHeld();
    this._setBusinessTyping(false);
    this._socketFailures++;
    this._notBefore = isReplaced ? Infinity : retryAfterMs && this._ports.clock.now() + retryAfterMs;
    this._reconnectIn(
      isReplaced ? Infinity : Math.max(backoff(this._socketFailures, this._ports.random), retryAfterMs),
    );
    if (this.connection === "live") {
      this._setConnection(isReplaced ? "polling" : "connecting");
      if (!isReplaced) this._noticeLater();
    }
    if (isReplaced) this._poll();
    else if (!this._syncing) this._pollLater();
  }

  /** @param sequence null when it is the socket of a moment ago: what it brought in the meantime is asked for anyway */
  ready(sequence: number | null): void {
    this._cancelHeld = this._scope.after(HELD_MS, () => (this._socketFailures = 0));
    this._retry.wake();
    this._cancelPoll();
    this._cancelNotice();
    this._stream.heardOf(sequence ?? 0);
    this._setConnection("live");
    if (this._resumed) void this._sync();
  }

  received(event: Parameters<Listener["received"]>[0]): void {
    if (!("kind" in event)) {
      const changes = this._stream.receive(event);
      if (changes.some(({ what }) => what.kind === "created" && what.message.sender === "business")) {
        this._setBusinessTyping(false);
      }
      if (changes.length) this._host.changed(changes);
      this._line.tell();
      if (this._stream.behind) void this._sync();
      return;
    }
    switch (event.kind) {
      case "typing":
        this._setBusinessTyping(event.typing);
        break;
      case "unread":
        this._stream.unreadInAll = event.unreadCount;
        this._host.changed();
        break;
      case "availability":
        this._host.availability(event);
        break;
    }
  }

  private _noticeLater(): void {
    this._cancelNotice();
    this._cancelNotice = this._scope.after(NOTICE_MS, () => {
      if (this.connection === "connecting") this._setConnection("reconnecting");
    });
  }

  private _setConnection(connection: Connection): void {
    if (this.connection === connection) return;
    this.connection = connection;
    this._host.changed();
  }

  /** The API ends it after eight seconds. This is for the case that its word does not reach us. */
  private _setBusinessTyping(typing: boolean): void {
    this._cancelBusinessTyping();
    if (typing) {
      this._cancelBusinessTyping = this._scope.after(TYPING_EXPIRES_MS, () => this._setBusinessTyping(false));
    }
    if (this.businessTyping === typing) return;
    this.businessTyping = typing;
    this._host.changed();
  }
}
