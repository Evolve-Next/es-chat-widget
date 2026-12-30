import type { AvailabilityAnswer, ConversationAnswer, Failure, VisitorFrame } from "../contract/visitor";
import { readFrame } from "../contract/visitor";
import type { VisitorApi } from "../contract/visitor-api";
import { backoff } from "./backoff";
import type { Change } from "./message";
import type { LiveSocket, Ports } from "./ports";
import type { Scope } from "./scope";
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
const TYPING_REFRESH_MS = 3000;
const TYPING_IDLE_MS = 5000;
const TYPING_EXPIRES_MS = 8000;

const TERMINAL = new Set(["expired", "revoked", "credential", "hidden", "update"]);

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
  private _wakeSync: (() => void) | null = null;

  private _socket: LiveSocket | null = null;
  /** The API said `conversation.ready` on this socket. */
  private _isReady = false;
  private _socketFailures = 0;
  private _cancelReconnect = () => {};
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

  /** The page became visible or hidden, went online or offline. */
  pageChanged(): void {
    const { visible, online } = this._ports.page.state();
    this._beat();
    if (!visible) this.typing(false);
    if (!online) return;
    this._wakeSync?.();
    if (!this._resumed || this._isReady) return;
    this._connect();
    if (this._socketFailures) this._poll();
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
    this._wakeSync?.();
    void this._sync();
  }

  // Synchronisation over HTTP

  private async _sync(): Promise<void> {
    if (this._syncing) return;
    this._syncing = true;
    for (let failures = 0; this._incomplete;) {
      const before = this._progress;
      const failure = await this._step();
      if (failure && TERMINAL.has(failure.verdict)) return this._host.over(failure);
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
      const slowest = this._socketFailures ? POLL_MS : 0;
      await this._pause(Math.max(backoff(failures, this._ports.random), failure?.retryAfterMs ?? 0, slowest));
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
    while (!this._ports.page.state().online) await this._pause(null);

    if (!this._resumed) {
      const answer = await this._scope.settle(this._api.conversation(this._secret));
      if (!answer.ok) return answer;
      this._resumed = true;
      if (!stream.loaded) stream.begin(answer.value);
      this._host.resumed(answer.value);
      this._connect();
      return null;
    }
    if (!stream.loaded) {
      const answer = await this._scope.settle(this._api.history(this._secret));
      if (!answer.ok) return answer;
      stream.load(answer.value);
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

  /** Waits for `ms`, or with null until something wakes us: the connection returned, or the page is seen again. */
  private async _pause(ms: number | null): Promise<void> {
    await this._scope.settle(
      new Promise<void>((resolve) => {
        this._wakeSync = resolve;
        if (ms !== null) this._scope.after(ms, resolve);
      }),
    );
    this._wakeSync = null;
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
    this._cancelReconnect();
    /** Late words of a socket that was replaced, or of a conversation that is over, count for nothing. */
    const current = () => this._socket === socket && this._scope.holds();
    const socket: LiveSocket = this._ports.openSocket(this._secret, {
      connected: () => {
        if (current()) this._cancelReadyTimeout = this._scope.after(READY_TIMEOUT_MS, () => this._lost(0));
      },
      frame: (frame) => {
        if (current()) this._receive(frame);
      },
      refused: (failure) => {
        if (!current()) return;
        if (TERMINAL.has(failure.verdict)) this._host.over(failure);
        else this._lost(failure.retryAfterMs);
      },
      lost: () => {
        if (current()) this._lost(0);
      },
    });
    this._socket = socket;
  }

  private _lost(retryAfterMs: number): void {
    this._socket?.close();
    this._socket = null;
    this._isReady = false;
    this._told = { delivered: null, read: null };
    this._typing = false;
    this._cancelTypingIdle();
    this._cancelReadyTimeout();
    this._cancelHeartbeat();
    this._setBusinessTyping(false);
    this._socketFailures++;
    if (this.connection === "live") {
      this._setConnection("connecting");
      this._noticeLater();
    }
    const wait = Math.max(backoff(this._socketFailures, this._ports.random), retryAfterMs);
    this._cancelReconnect = this._scope.after(wait, () => this._connect());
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
        this._socketFailures = 0;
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
