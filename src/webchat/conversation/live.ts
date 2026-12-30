import type { AvailabilityAnswer, ConversationAnswer, Failure, VisitorFrame } from "../contract/visitor";
import { OVER, readFrame } from "../contract/visitor";
import type { VisitorApi } from "../contract/visitor-api";
import { backoff } from "./backoff";
import type { Change } from "./message";
import type { LiveSocket, Ports } from "./ports";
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
const HEARTBEAT_MS = 30_000;
/** The API follows an accepted connection with `conversation.ready`. */
const READY_TIMEOUT_MS = 20_000;
/** A connection that lived this long counts as a success: the next one that breaks is replaced quickly again. */
const HELD_MS = 30_000;
const TYPING_REFRESH_MS = 3000;
const TYPING_IDLE_MS = 5000;
const TYPING_EXPIRES_MS = 8000;

/**
 * Keeps an open chat up to date, from open to minimise: GET /conversation, the history, the events after it, then live
 * events over a socket, or the events every five seconds while there is no socket.
 */
export class Live {
  connection: Connection = "connecting";
  businessTyping = false;

  private _ports: Ports;
  private _api: VisitorApi;
  private _secret: string;
  private _stream: Stream;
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

  private _socket: LiveSocket | null = null;
  /** The API said `conversation.ready` on this socket. */
  private _isReady = false;
  private _socketFailures = 0;
  private _cancelReconnect: (() => void) | null = null;
  /** The API asked for patience until then. */
  private _notBefore = 0;
  private _cancelHeld = () => {};
  private _pollPlanned = false;
  private _cancelPoll = () => {};
  private _cancelNotice = () => {};
  private _cancelHeartbeat = () => {};
  private _cancelReadyTimeout = () => {};

  /** Positions sent on this socket. */
  private _told: Record<"delivered" | "read", string | null> = { delivered: null, read: null };

  private _typing = false;
  private _typingSentAt = 0;
  private _cancelTypingIdle = () => {};
  private _cancelBusinessTyping = () => {};

  constructor(options: {
    ports: Ports;
    api: VisitorApi;
    secret: string;
    stream: Stream;
    scope: Scope;
    host: LiveHost;
  }) {
    this._ports = options.ports;
    this._api = options.api;
    this._secret = options.secret;
    this._stream = options.stream;
    this._scope = options.scope;
    this._host = options.host;
    this._retry = new Pause(this._scope);
    this._page = new Pause(this._scope);
    this._wasOnline = this._ports.page.state().online;
    this._scope.onClose(() => {
      this.typing(false);
      this._socket?.close();
      this._socket = null;
    });
  }

  start(): void {
    this._noticeLater();
    void this._sync();
  }

  /**
   * The page became visible or hidden, went online or offline. Only a connection that returned ends the wait before a
   * retry: somebody who looks away and back would ask more often than the API can bear.
   */
  pageChanged(): void {
    const { visible, online } = this._ports.page.state();
    const isBackOnline = online && !this._wasOnline;
    this._wasOnline = online;
    this._beat();
    if (!visible) this.typing(false);
    if (!online) return;
    this._page.wake();
    if (isBackOnline) {
      this._retry.wake();
      if (this._resumed) this._reconnectIn(this._notBefore - this._ports.clock.now());
    }
    if (this._resumed && this._socketFailures && !this._pollPlanned) this._poll();
  }

  /** Tells the API how far the Visitor received and read, as far as it does not know. */
  tellPositions(): void {
    if (!this._isReady || !this._socket) return;
    const untold = this._stream.untold;
    for (const kind of ["delivered", "read"] as const) {
      const id = untold[kind];
      if (!id || id === this._told[kind]) continue;
      this._told[kind] = id;
      this._send({ event: `message.${kind}`, data: { through_message_id: id } });
    }
  }

  /** Called on each input with true, and with false when the field is empty, sent or closed. */
  typing(active: boolean): void {
    this._cancelTypingIdle();
    if (!active) {
      if (this._typing) this._send({ event: "typing.changed", data: { typing: false } });
      this._typing = false;
      return;
    }
    if (!this._isReady) return;
    const now = this._ports.clock.now();
    if (!this._typing || now - this._typingSentAt >= TYPING_REFRESH_MS) {
      this._typing = true;
      this._typingSentAt = now;
      this._send({ event: "typing.changed", data: { typing: true } });
    }
    this._cancelTypingIdle = this._scope.after(TYPING_IDLE_MS, () => this.typing(false));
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
    for (let failures = 0; this._incomplete;) {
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
        failures = 0;
        continue;
      }
      failures++;
      if (failure?.verdict === "cursor" && failures === 1) continue;
      if (failure && this.connection === "polling") this._setConnection("reconnecting");
      const slowest = this._socketFailures && !this._isReady ? POLL_MS : 0;
      const atLeast = failure?.retryAfterMs ?? 0;
      await this._retry.sleep(Math.max(backoff(failures, this._ports.random), atLeast, slowest), atLeast);
    }
    this._syncing = false;
    this.tellPositions();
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
      this.tellPositions();
      this._host.changed();
      return null;
    }
    const answer = await this._scope.settle(this._api.events(this._secret, stream.checkpoint ?? ""));
    if (!answer.ok) return answer;
    const changes = stream.receivePage(answer.value);
    if (!changes) return { ok: false, verdict: "cursor", code: "GAP", retryAfterMs: 0, siteKey: null };
    this._ask = answer.value.hasMore;
    if (!this._isReady && this._socketFailures) this._setConnection("polling");
    this._host.changed(changes);
    return null;
  }

  // Without a socket

  private _pollLater(): void {
    if (this._pollPlanned || !this._socketFailures || this._isReady) return;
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
    if (this._isReady || !this._ports.page.state().visible) return;
    this._cancelPoll();
    this._ask = true;
    void this._sync();
  }

  // The socket

  private _connect(): void {
    if (this._socket || !this._scope.active || !this._ports.page.state().online) return;
    this._cancelReconnect?.();
    this._cancelReconnect = null;
    /** For each step, as a connection can die without a word. */
    const expect = () => {
      this._cancelReadyTimeout();
      this._cancelReadyTimeout = this._scope.after(READY_TIMEOUT_MS, () => this._lost(0));
    };
    /** Late words of a socket that was replaced, or of a conversation that is over, count for nothing. */
    const current = () => this._socket === socket && this._scope.holds();
    const socket: LiveSocket = this._ports.openSocket(this._secret, {
      connected: () => {
        if (current()) expect();
      },
      frame: (frame) => {
        if (current()) this._receive(frame);
      },
      refused: (failure) => {
        if (!current()) return;
        if (OVER.has(failure.verdict)) this._host.over(failure);
        else this._lost(failure.retryAfterMs);
      },
      lost: () => {
        if (current()) this._lost(0);
      },
    });
    this._socket = socket;
    expect();
  }

  private _reconnectIn(ms: number): void {
    this._cancelReconnect?.();
    this._cancelReconnect = null;
    if (ms <= 0) return this._connect();
    this._cancelReconnect = this._scope.after(ms, () => {
      this._cancelReconnect = null;
      this._connect();
    });
  }

  private _lost(retryAfterMs: number): void {
    this._socket?.close();
    this._socket = null;
    this._isReady = false;
    this._told = { delivered: null, read: null };
    this._typing = false;
    this._cancelTypingIdle();
    this._cancelReadyTimeout();
    this._cancelHeld();
    this._cancelHeartbeat();
    this._setBusinessTyping(false);
    this._socketFailures++;
    if (this.connection === "live") {
      this._setConnection("connecting");
      this._noticeLater();
    }
    this._notBefore = this._ports.clock.now() + retryAfterMs;
    this._reconnectIn(Math.max(backoff(this._socketFailures, this._ports.random), retryAfterMs));
    if (!this._syncing) this._pollLater();
  }

  private _receive(frame: unknown): void {
    const received = readFrame(frame);
    if (!received) return;
    if (!("kind" in received)) {
      const changes = this._stream.receive(received);
      if (changes.some(({ what }) => what.kind === "created" && what.message.sender === "business")) {
        this._setBusinessTyping(false);
      }
      if (changes.length) this._host.changed(changes);
      this.tellPositions();
      if (this._stream.behind) void this._sync();
      return;
    }
    switch (received.kind) {
      case "ready":
        this._cancelReadyTimeout();
        this._isReady = true;
        this._cancelHeld = this._scope.after(HELD_MS, () => (this._socketFailures = 0));
        this._cancelPoll();
        this._cancelNotice();
        this._stream.heardOf(received.sequence);
        this._setConnection("live");
        this._beat();
        this.tellPositions();
        if (this._resumed) void this._sync();
        break;
      case "typing":
        this._setBusinessTyping(received.typing);
        break;
      case "unread":
        this._stream.unreadInAll = received.unreadCount;
        this._host.changed();
        break;
      case "availability":
        this._host.availability(received);
        break;
      case "over":
        this._host.over(received.failure);
        break;
    }
  }

  private _send(frame: VisitorFrame): void {
    if (this._isReady) this._socket?.send(frame);
  }

  /** Presence: now, and every 30 seconds while the chat can be seen. */
  private _beat(): void {
    this._cancelHeartbeat();
    if (!this._isReady || !this._ports.page.state().visible) return;
    this._send({ event: "presence.heartbeat", data: { chat_open: true, visible: true } });
    this._cancelHeartbeat = this._scope.after(HEARTBEAT_MS, () => this._beat());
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
