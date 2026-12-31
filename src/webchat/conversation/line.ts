import type { Failure, Signal, VisitorFrame } from "../contract/visitor";
import { OVER, readFrame } from "../contract/visitor";
import type { Change, Position } from "./message";
import type { LiveSocket, Ports } from "./ports";
import { Scope } from "./scope";
import type { Stream } from "./stream";

/** The API follows an accepted connection with `conversation.ready`. */
const READY_TIMEOUT_MS = 20_000;
const HEARTBEAT_MS = 30_000;
const TYPING_REFRESH_MS = 3000;
/** Socket.IO drops what arrives together with the end of a socket. */
export const LAST_WORDS_MS = 250;
/** The API ignores, without a word, what is more than 20 events in 10 seconds. The network can push them together. */
const WINDOW_MS = 12_000;
/** So the last words always find room: two positions, typing and the heartbeat. */
const ROOM = { usual: 15, last: 19, goodbye: 20 };

const NOTHING: Position = { delivered: null, read: null };

/** The open chat, which hears what comes over the line. */
export interface Listener {
  ready(sequence: number | null): void;
  received(event: Change | Exclude<Signal, { kind: "ready" | "over" }>): void;
  /** @param isReplaced the API gave the place to another tab. Otherwise a deployment, or the network */
  lost(retryAfterMs: number, isReplaced: boolean): void;
}

/**
 * The socket of one conversation, never more than one, and what the Visitor's side has to say on it.
 *
 * | State      | Ends with                                                                                        |
 * | ---------- | ------------------------------------------------------------------------------------------------ |
 * | none       | `connect`, which only the open chat (`Live`) calls: it alone knows when to try again             |
 * | connecting | `conversation.ready` → ready. Refused, lost, silent for 20 s, or minimised → none                |
 * | ready      | lost → none. Minimised → leaving                                                                 |
 * | leaving    | 250 ms, or lost → none. Opened again → ready: it stays the same socket                           |
 *
 * From each state `close` leads to none at once and without a word: the conversation or Web chat is over, or the page is
 * gone. Everything that waits belongs to one socket, and ends with it.
 */
export class Line {
  /** The API said `conversation.ready` on this socket. */
  isReady = false;

  private _ports: Ports;
  private _stream: Stream;
  private _scope: Scope;
  private _over: (failure: Failure) => void;

  private _socket: LiveSocket | null = null;
  /** null while leaving, or without a socket. */
  private _listener: Listener | null = null;
  /** From the opening of the socket to its end. */
  private _life: Scope;
  private _cancelEnd = () => {};

  // What the API was told on this socket
  private _spent = 0;
  private _isTyping = false;
  private _isTypingDue = false;
  private _told = NOTHING;
  private _typingToldAt: number | null = null;
  private _isPresent = false;
  private _isBeatDue = true;

  /** @param options.over the conversation is over, or Web chat is: heard on the socket, also while leaving */
  constructor(options: { ports: Ports; stream: Stream; scope: Scope; over(failure: Failure): void }) {
    this._ports = options.ports;
    this._stream = options.stream;
    this._scope = options.scope;
    this._over = options.over;
    this._life = new Scope(this._ports.clock);
    this._scope.onClose(() => this.close());
  }

  /** @returns whether there was a socket already: the one that was leaving */
  takeBack(listener: Listener): boolean {
    if (!this.isReady) return false;
    this._cancelEnd();
    this._listener = listener;
    listener.ready(null);
    this.tell();
    return true;
  }

  connect(secret: string, listener: Listener): void {
    if (this._socket) return;
    this._listener = listener;
    const life = (this._life = new Scope(this._ports.clock, () => this._scope.holds()));
    this._spent = 0;
    this._told = NOTHING;
    this._typingToldAt = null;
    this._isPresent = false;
    const lost = (retryAfterMs = 0, isReplaced = false) => {
      const heard = this._listener;
      this.close();
      heard?.lost(retryAfterMs, isReplaced);
    };
    /** For each step, as a connection can die without a word. */
    const expect = () => {
      this._cancelEnd();
      this._cancelEnd = life.after(READY_TIMEOUT_MS, lost);
    };
    const socket = this._ports.openSocket(secret, {
      connected: () => {
        if (life.holds()) expect();
      },
      frame: (frame) => {
        const event = readFrame(frame);
        // Before anything else: after this the socket knows better than what another tab left in the storage
        if (life.active && event && "kind" in event && event.kind === "over") return this._over(event.failure);
        if (!life.holds() || !event) return;
        if (!("kind" in event)) {
          if (this._listener) this._listener.received(event);
          // The answers to the last words
          else this._stream.receive(event);
          return;
        }
        if (event.kind === "ready") {
          this._cancelEnd();
          this.isReady = true;
          this._listener?.ready(event.sequence);
          this.tell();
        } else if (event.kind !== "over") this._listener?.received(event);
      },
      refused: (failure) => {
        if (!life.holds()) return;
        if (OVER.has(failure.verdict)) this._over(failure);
        else lost(failure.retryAfterMs);
      },
      lost: (isReplaced) => {
        if (life.holds()) lost(0, isReplaced);
      },
    });
    this._socket = socket;
    expect();
  }

  /** The chat was minimised. */
  leave(): void {
    if (!this.isReady) return this.close();
    this._listener = null;
    this._isTyping = false;
    this._sayNews(ROOM.last);
    if (this._isPresent) this._isPresent = !this._sayPresence(false, ROOM.goodbye);
    this._cancelEnd = this._life.after(LAST_WORDS_MS, () => this.close());
  }

  close(): void {
    const socket = this._socket;
    this._socket = this._listener = null;
    this.isReady = this._isTyping = false;
    this._life.close();
    socket?.close();
  }

  /** The Visitor writes, or stopped. Nobody hears of it later: without a socket it is forgotten. */
  type(isTyping: boolean): void {
    this._isTyping = isTyping && this.isReady;
    const told = this._typingToldAt;
    this._isTypingDue = told === null || Math.abs(this._ports.clock.now() - told) >= TYPING_REFRESH_MS;
    this.tell();
  }

  /** Says what the API does not know yet. What finds no room waits, and is out of date by then or said together. */
  tell(): void {
    if (!this.isReady || !this._listener) return;
    this._sayNews(ROOM.usual);
    if ((this._isPresent && !this._isBeatDue) || !this._ports.page.state().visible) return;
    if (!this._sayPresence(true, ROOM.usual)) return;
    this._isPresent = true;
    this._isBeatDue = false;
    this._cancelBeat();
    this._cancelBeat = this._life.after(HEARTBEAT_MS, () => {
      this._isBeatDue = true;
      // A position that the API has confirmed is not told again. One that it ignored is
      this._told = NOTHING;
      this.tell();
    });
  }
  private _cancelBeat = () => {};

  private _sayNews(room: number): void {
    const untold = this._stream.untold;
    for (const kind of ["delivered", "read"] as const) {
      const id = untold[kind];
      if (!id || id === this._told[kind]) continue;
      if (this._say({ event: `message.${kind}`, data: { through_message_id: id } }, room)) {
        this._told = { ...this._told, [kind]: id };
      }
    }
    const typing = this._isTyping;
    if (typing ? !this._isTypingDue : this._typingToldAt === null) return;
    if (!this._say({ event: "typing.changed", data: { typing } }, room)) return;
    this._typingToldAt = typing ? this._ports.clock.now() : null;
    this._isTypingDue = false;
  }

  private _sayPresence(isOpen: boolean, room: number): boolean {
    const { visible } = this._ports.page.state();
    return this._say({ event: "presence.heartbeat", data: { chat_open: isOpen, visible } }, room);
  }

  /** @returns false when there is no room for it now. `tell` comes again when there is */
  private _say(frame: VisitorFrame, room: number): boolean {
    if (this._spent >= room) return false;
    this._spent++;
    this._life.after(WINDOW_MS, () => {
      this._spent--;
      this.tell();
    });
    this._socket?.send(frame);
    return true;
  }
}
