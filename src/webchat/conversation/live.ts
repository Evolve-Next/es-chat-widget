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

  #ports: Ports;
  #api: VisitorApi;
  #secret: string;
  #stream: Stream;
  #scope: Scope;
  #host: LiveHost;

  #resumed = false;
  /** Ask for events even if we heard of none: at the start, and when polling. */
  #ask = true;
  #syncing = false;
  #wakeSync: (() => void) | null = null;

  #socket: LiveSocket | null = null;
  /** The API said `conversation.ready` on this socket. */
  #isReady = false;
  #socketFailures = 0;
  #cancelReconnect = () => {};
  #pollPlanned = false;
  #cancelPoll = () => {};
  #cancelNotice = () => {};
  #cancelHeartbeat = () => {};
  #cancelReadyTimeout = () => {};

  /** Positions sent on this socket. */
  #told: Record<"delivered" | "read", string | null> = { delivered: null, read: null };

  #typing = false;
  #typingSentAt = 0;
  #cancelTypingIdle = () => {};
  #cancelBusinessTyping = () => {};

  constructor(options: {
    ports: Ports;
    api: VisitorApi;
    secret: string;
    stream: Stream;
    scope: Scope;
    host: LiveHost;
  }) {
    this.#ports = options.ports;
    this.#api = options.api;
    this.#secret = options.secret;
    this.#stream = options.stream;
    this.#scope = options.scope;
    this.#host = options.host;
    this.#scope.onClose(() => {
      this.typing(false);
      this.#socket?.close();
      this.#socket = null;
    });
  }

  start(): void {
    this.#noticeLater();
    void this.#sync();
  }

  /** The page became visible or hidden, went online or offline. */
  pageChanged(): void {
    const { visible, online } = this.#ports.page.state();
    this.#beat();
    if (!visible) this.typing(false);
    if (!online) return;
    this.#wakeSync?.();
    if (!this.#resumed || this.#isReady) return;
    this.#connect();
    if (this.#socketFailures) this.#poll();
  }

  /** Tells the API how far the Visitor received and read, as far as it does not know. */
  tellPositions(): void {
    if (!this.#isReady || !this.#socket) return;
    const untold = this.#stream.untold;
    for (const kind of ["delivered", "read"] as const) {
      const id = untold[kind];
      if (!id || id === this.#told[kind]) continue;
      this.#told[kind] = id;
      this.#send({ event: `message.${kind}`, data: { through_message_id: id } });
    }
  }

  /** Called on each input with true, and with false when the field is empty, sent or closed. */
  typing(active: boolean): void {
    this.#cancelTypingIdle();
    if (!active) {
      if (this.#typing) this.#send({ event: "typing.changed", data: { typing: false } });
      this.#typing = false;
      return;
    }
    if (!this.#isReady) return;
    const now = this.#ports.clock.now();
    if (!this.#typing || now - this.#typingSentAt >= TYPING_REFRESH_MS) {
      this.#typing = true;
      this.#typingSentAt = now;
      this.#send({ event: "typing.changed", data: { typing: true } });
    }
    this.#cancelTypingIdle = this.#scope.after(TYPING_IDLE_MS, () => this.typing(false));
  }

  /** History can no longer be continued: start over with the latest page. */
  reload(): void {
    this.#stream.loaded = false;
    this.#resumed = false;
    this.#ask = true;
    this.#wakeSync?.();
    void this.#sync();
  }

  // Synchronisation over HTTP

  async #sync(): Promise<void> {
    if (this.#syncing) return;
    this.#syncing = true;
    for (let failures = 0; this.#incomplete; ) {
      const before = this.#progress;
      const failure = await this.#step();
      if (failure && TERMINAL.has(failure.verdict)) return this.#host.over(failure);
      if (failure?.verdict === "cursor") {
        this.#stream.loaded = false;
        this.#resumed = false;
        this.#ask = true;
      }
      // Nothing new, although we know of more: the event is on its way, or something is wrong. Do not hurry
      const stuck = !failure && this.#incomplete && this.#progress === before;
      if (!failure && !stuck) {
        failures = 0;
        continue;
      }
      failures++;
      if (failure?.verdict === "cursor" && failures === 1) continue;
      if (failure && this.connection === "polling") this.#setConnection("reconnecting");
      const slowest = this.#socketFailures ? POLL_MS : 0;
      await this.#pause(Math.max(backoff(failures, this.#ports.random), failure?.retryAfterMs ?? 0, slowest));
    }
    this.#syncing = false;
    this.tellPositions();
    this.#pollLater();
  }

  get #incomplete(): boolean {
    return !this.#resumed || !this.#stream.loaded || this.#ask || this.#stream.behind;
  }

  get #progress(): string {
    return [this.#resumed, this.#stream.loaded, this.#stream.checkpoint, this.#stream.sequence].join();
  }

  /** The next request that is missing, in the order of the contract. */
  async #step(): Promise<Failure | null> {
    const stream = this.#stream;
    while (!this.#ports.page.state().online) await this.#pause(null);

    if (!this.#resumed) {
      const answer = await this.#scope.settle(this.#api.conversation(this.#secret));
      if (!answer.ok) return answer;
      this.#resumed = true;
      if (!stream.loaded) stream.begin(answer.value);
      this.#host.resumed(answer.value);
      this.#connect();
      return null;
    }
    if (!stream.loaded) {
      const answer = await this.#scope.settle(this.#api.history(this.#secret));
      if (!answer.ok) return answer;
      stream.load(answer.value);
      this.#host.changed();
      return null;
    }
    const answer = await this.#scope.settle(this.#api.events(this.#secret, stream.checkpoint ?? ""));
    if (!answer.ok) return answer;
    const changes = stream.receivePage(answer.value);
    if (!changes) return { ok: false, verdict: "cursor", code: "GAP", retryAfterMs: 0, siteKey: null };
    this.#ask = answer.value.hasMore;
    if (!this.#isReady && this.#socketFailures) this.#setConnection("polling");
    this.#host.changed(changes);
    return null;
  }

  /** Waits for `ms`, or with null until something wakes us: the connection returned, or the page is seen again. */
  async #pause(ms: number | null): Promise<void> {
    await this.#scope.settle(
      new Promise<void>((resolve) => {
        this.#wakeSync = resolve;
        if (ms !== null) this.#scope.after(ms, resolve);
      }),
    );
    this.#wakeSync = null;
  }

  // Without a socket

  #pollLater(): void {
    if (this.#pollPlanned || !this.#socketFailures || this.#isReady) return;
    this.#pollPlanned = true;
    const cancel = this.#scope.after(POLL_MS, () => {
      this.#pollPlanned = false;
      this.#poll();
    });
    this.#cancelPoll = () => {
      this.#pollPlanned = false;
      cancel();
    };
  }

  /** A page that nobody sees asks for nothing. It asks when it is seen again. */
  #poll(): void {
    if (this.#isReady || !this.#ports.page.state().visible) return;
    this.#cancelPoll();
    this.#ask = true;
    void this.#sync();
  }

  // The socket

  #connect(): void {
    if (this.#socket || !this.#scope.active || !this.#ports.page.state().online) return;
    this.#cancelReconnect();
    /** Late words of a socket that was replaced, or of a conversation that is over, count for nothing. */
    const current = () => this.#socket === socket && this.#scope.holds();
    const socket: LiveSocket = this.#ports.openSocket(this.#secret, {
      connected: () => {
        if (current()) this.#cancelReadyTimeout = this.#scope.after(READY_TIMEOUT_MS, () => this.#lost(0));
      },
      frame: (frame) => {
        if (current()) this.#receive(frame);
      },
      refused: (failure) => {
        if (!current()) return;
        if (TERMINAL.has(failure.verdict)) this.#host.over(failure);
        else this.#lost(failure.retryAfterMs);
      },
      lost: () => {
        if (current()) this.#lost(0);
      },
    });
    this.#socket = socket;
  }

  #lost(retryAfterMs: number): void {
    this.#socket?.close();
    this.#socket = null;
    this.#isReady = false;
    this.#told = { delivered: null, read: null };
    this.#typing = false;
    this.#cancelTypingIdle();
    this.#cancelReadyTimeout();
    this.#cancelHeartbeat();
    this.#setBusinessTyping(false);
    this.#socketFailures++;
    if (this.connection === "live") {
      this.#setConnection("connecting");
      this.#noticeLater();
    }
    const wait = Math.max(backoff(this.#socketFailures, this.#ports.random), retryAfterMs);
    this.#cancelReconnect = this.#scope.after(wait, () => this.#connect());
    if (!this.#syncing) this.#pollLater();
  }

  #receive(frame: unknown): void {
    const received = readFrame(frame);
    if (!received) return;
    if (!("kind" in received)) {
      const changes = this.#stream.receive(received);
      if (changes.some(({ what }) => what.kind === "created" && what.message.sender === "business")) {
        this.#setBusinessTyping(false);
      }
      if (changes.length) this.#host.changed(changes);
      this.tellPositions();
      if (this.#stream.behind) void this.#sync();
      return;
    }
    switch (received.kind) {
      case "ready":
        this.#cancelReadyTimeout();
        this.#isReady = true;
        this.#socketFailures = 0;
        this.#cancelPoll();
        this.#cancelNotice();
        this.#stream.heardOf(received.sequence);
        this.#setConnection("live");
        this.#beat();
        this.tellPositions();
        if (this.#resumed) void this.#sync();
        break;
      case "typing":
        this.#setBusinessTyping(received.typing);
        break;
      case "unread":
        this.#stream.unreadInAll = received.unreadCount;
        this.#host.changed();
        break;
      case "availability":
        this.#host.availability(received);
        break;
      case "over":
        this.#host.over(received.failure);
        break;
    }
  }

  #send(frame: VisitorFrame): void {
    if (this.#isReady) this.#socket?.send(frame);
  }

  /** Presence: now, and every 30 seconds while the chat can be seen. */
  #beat(): void {
    this.#cancelHeartbeat();
    if (!this.#isReady || !this.#ports.page.state().visible) return;
    this.#send({ event: "presence.heartbeat", data: { chat_open: true, visible: true } });
    this.#cancelHeartbeat = this.#scope.after(HEARTBEAT_MS, () => this.#beat());
  }

  #noticeLater(): void {
    this.#cancelNotice();
    this.#cancelNotice = this.#scope.after(NOTICE_MS, () => {
      if (this.connection === "connecting") this.#setConnection("reconnecting");
    });
  }

  #setConnection(connection: Connection): void {
    if (this.connection === connection) return;
    this.connection = connection;
    this.#host.changed();
  }

  /** The API ends it after eight seconds. This is for the case that its word does not reach us. */
  #setBusinessTyping(typing: boolean): void {
    this.#cancelBusinessTyping();
    if (typing) {
      this.#cancelBusinessTyping = this.#scope.after(TYPING_EXPIRES_MS, () => this.#setBusinessTyping(false));
    }
    if (this.businessTyping === typing) return;
    this.businessTyping = typing;
    this.#host.changed();
  }
}
