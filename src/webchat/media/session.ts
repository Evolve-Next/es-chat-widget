import type { Clock } from "../conversation/ports";
import { Scope } from "../conversation/scope";
import type { Chat } from "./ports";

/** What files belong to: one conversation, for as long as it is the one of this browser. */
export interface Session {
  secret: string;
  /** Over with the conversation. What waits inside it can never reach the next one. */
  scope: Scope;
}

/** Follows the conversation of the engine from one to the next. */
export class Sessions {
  private _current: Session | null = null;
  private _chat: Chat;
  private _clock: Clock;
  private _changed: () => void;
  private _isClosed = false;
  private _unsubscribe: () => void;

  /** @param changed another conversation, or none. The old scope is closed by then */
  constructor(chat: Chat, clock: Clock, changed: () => void) {
    this._chat = chat;
    this._clock = clock;
    this._changed = changed;
    this._unsubscribe = chat.subscribe(() => void this.current);
  }

  /** The session of this moment. Notices a change that nobody announced yet. */
  get current(): Session | null {
    this._enter(this._isClosed ? null : this._chat.secret());
    return this._current;
  }

  /** For good: there is no session after this. */
  close(): void {
    this._isClosed = true;
    this._unsubscribe();
    this._enter(null);
  }

  private _enter(secret: string | null): void {
    const old = this._current;
    if ((old?.secret ?? null) === secret) return;
    let session: Session | null = null;
    if (secret) {
      const scope: Scope = new Scope(this._clock, () => this.current?.scope === scope);
      session = { secret, scope };
    }
    this._current = session;
    old?.scope.close();
    this._changed();
  }
}
