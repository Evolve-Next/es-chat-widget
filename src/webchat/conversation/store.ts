import type { Submission, VisitorContext } from "../contract/visitor";
import type { SharedStorage } from "./ports";

/** The secret that opens one conversation, and what the tabs need to know about it. */
export interface Identity {
  /** Names the conversation among the tabs of this browser. Not derived from the secret, and unknown to the API. */
  id: string;
  secret: string;
  /** The API accepted a first message. Until then there may be no conversation at all. */
  accepted: boolean;
}

/** A send that is not acknowledged. */
export interface PendingSend {
  /** `client_message_id` */
  id: string;
  submission: Submission;
  context: VisitorContext;
  /** When the Visitor sent it. */
  at: number;
  /** Goes to POST /conversations. A retry goes where the first attempt went. */
  isStart: boolean;
  /** Why it failed; null while it is being sent. */
  failure: string | null;
  /** Failed only because nobody answered in time: sent again when the connection returns. */
  resumes: boolean;
  /** The tab that sends it, and until when the others leave it to that tab. */
  owner: string;
  leaseUntil: number;
}

/** What the tabs share about unread messages. */
export interface Seen {
  unread: number;
  /** The Visitor's read position, which the API may not know yet. */
  read: string | null;
  /** When a tab last asked for the unread count. */
  polledAt: number;
  /** The last message that a tab drew attention to. */
  alerted: string | null;
}

const PREFIX = "es-webchat:";
const NOTHING_SEEN: Seen = { unread: 0, read: null, polledAt: 0, alerted: null };

/** Whether this browser holds anything of Web chat: a conversation, or a reset that is not finished. */
export const hasStoredChat = (keys: string[]): boolean => keys.some((key) => key.startsWith(PREFIX));

/**
 * What the tabs of one origin keep together. Each fact has a key of its own, so that two tabs that write different facts
 * at the same moment do not undo each other. What the browser refuses to store is kept in memory instead.
 *
 * An identity belongs to a business, but the public settings do not name the business, only the widget key does. After a
 * key was regenerated, `strangers` finds the identities under other keys.
 */
export class Store {
  /** The browser refused to store something: a reload loses the conversation. */
  blocked: boolean;
  private _memory = new Map<string, string>();
  private _shared: SharedStorage | null;
  private _widgetKey: string;

  constructor(shared: SharedStorage | null, widgetKey: string) {
    this._shared = shared;
    this._widgetKey = widgetKey;
    this.blocked = shared === null;
    this._keys("");
  }

  identity(): Identity | null {
    return this._read<Identity>(`id:${this._widgetKey}`);
  }

  saveIdentity(identity: Identity): void {
    this._write(`id:${this._widgetKey}`, identity);
  }

  /** Identities under other widget keys, of this business or of another one on the same website. */
  strangers(): Identity[] {
    return this._keys("id:")
      .filter((key) => key !== `id:${this._widgetKey}`)
      .flatMap((key) => this._read<Identity>(key) ?? []);
  }

  /** The key was regenerated: this identity goes on under the new one. */
  adopt(stranger: Identity): void {
    this.saveIdentity(stranger);
    for (const key of this._keys("id:")) {
      if (key !== `id:${this._widgetKey}` && this._read<Identity>(key)?.id === stranger.id) this._remove(key);
    }
  }

  pending(conversation: string): PendingSend[] {
    return this._keys(`out:${conversation}:`)
      .flatMap((key) => this._read<PendingSend>(key) ?? [])
      .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  }

  pendingSend(conversation: string, id: string): PendingSend | null {
    return this._read<PendingSend>(`out:${conversation}:${id}`);
  }

  savePending(conversation: string, send: PendingSend): void {
    this._write(`out:${conversation}:${send.id}`, send);
  }

  removePending(conversation: string, id: string): void {
    this._remove(`out:${conversation}:${id}`);
  }

  seen(conversation: string): Seen {
    return { ...NOTHING_SEEN, ...this._read<Partial<Seen>>(`seen:${conversation}`) };
  }

  saveSeen(conversation: string, change: Partial<Seen>): void {
    this._write(`seen:${conversation}`, { ...this.seen(conversation), ...change });
  }

  /** The conversation is over for this browser. Pending sends stay: their tabs still have to ask the Visitor. */
  forget(conversation: string): void {
    if (this.identity()?.id === conversation) this._remove(`id:${this._widgetKey}`);
    this._remove(`seen:${conversation}`);
  }

  /** Drops everything of the conversation but the secret, and that only to revoke it. */
  reset({ id, secret }: Identity): void {
    this._write(`revoke:${this._widgetKey}:${id}`, secret);
    for (const send of this._keys(`out:${id}:`)) this._remove(send);
    this.forget(id);
  }

  /** Secrets that the API still has to revoke. */
  revocations(): { id: string; secret: string }[] {
    const prefix = `revoke:${this._widgetKey}:`;
    return this._keys(prefix).flatMap((key) => {
      const secret = this._read<string>(key);
      return secret ? { id: key.slice(prefix.length), secret } : [];
    });
  }

  revoked(conversation: string): void {
    this._remove(`revoke:${this._widgetKey}:${conversation}`);
  }

  /**
   * Sends of conversations that ended while their tab was gone: nobody has given their text back to the Visitor. A reset
   * leaves none.
   */
  orphans(): { conversation: string; send: PendingSend }[] {
    const known = this._conversations();
    return this._keys("out:").flatMap((key) => {
      const conversation = key.split(":")[1]!;
      const send = known.has(conversation) ? null : this._read<PendingSend>(key);
      return send ? [{ conversation, send }] : [];
    });
  }

  /** Removes the read state of conversations that are over. */
  tidy(): void {
    const known = this._conversations();
    for (const key of this._keys("seen:")) if (!known.has(key.split(":")[1]!)) this._remove(key);
  }

  private _conversations(): Set<string> {
    return new Set([this.identity(), ...this.strangers()].flatMap((identity) => identity?.id ?? []));
  }

  private _keys(start: string): string[] {
    let shared: string[] = [];
    try {
      shared = this._shared?.keys() ?? [];
    } catch {
      this.blocked = true;
    }
    return [...new Set([...this._memory.keys(), ...shared])]
      .filter((key) => key.startsWith(PREFIX + start))
      .map((key) => key.slice(PREFIX.length));
  }

  private _read<T>(key: string): T | null {
    try {
      const value = this._memory.get(PREFIX + key) ?? this._shared?.get(PREFIX + key);
      return value ? (JSON.parse(value) as T) : null;
    } catch {
      return null;
    }
  }

  private _write(key: string, value: unknown): void {
    const text = JSON.stringify(value);
    try {
      if (!this._shared) throw new Error("no storage");
      this._shared.set(PREFIX + key, text);
      this._memory.delete(PREFIX + key);
    } catch {
      this.blocked = true;
      this._memory.set(PREFIX + key, text);
    }
  }

  private _remove(key: string): void {
    this._memory.delete(PREFIX + key);
    try {
      this._shared?.remove(PREFIX + key);
    } catch {
      this.blocked = true;
    }
  }
}
