import type { Submission, VisitorContext } from "../contract/visitor";
import type { SharedStorage } from "./ports";

/** Whose something in storage is. An older API names no scope, so then only the widget key says it. */
export interface Place {
  /** `scope` of the public settings: the business, whatever its widget key is at the moment. */
  scope: string | null;
  widgetKey: string;
}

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
  /** The tab that sends it, and since and until when the others leave it to that tab. */
  owner: string;
  /** The API's wait survives release and renewal of the tab's lease. */
  retry?: { leasedAt: number; leaseUntil: number } | null;
  leasedAt: number;
  leaseUntil: number;
}

/** How long the others still leave `send` alone. Not at all when it was leased in the future: the clock was set back. */
export const leaseLeft = (
  { leasedAt, leaseUntil }: Pick<PendingSend, "leasedAt" | "leaseUntil">,
  now: number,
): number => (leasedAt > now ? 0 : Math.max(leaseUntil - now, 0));

/** How the API ended a conversation. */
export type End = "expired" | "revoked";

/** What the tabs share about unread messages. */
export interface Seen {
  unread: number;
  /** The Visitor's read position, which the API may not know yet. */
  read: string | null;
  /** The last message that `unread` counts. */
  last: string | null;
  /** How many the Visitor read here that the API may still call unread. */
  untold: number;
  /** When a tab last asked for the unread count. */
  polledAt: number;
  /** The last message that a tab drew attention to. */
  alerted: string | null;
  /** The tab in which the Visitor looks at the chat, and until when to believe that. */
  watcher: string | null;
  watchedUntil: number;
}

/** Every key of ours starts like this. */
export const STORAGE_PREFIX = "es-webchat:";
/** One API's part of it. A secret opens a conversation at the API that knows it, so no other one ever gets to see it. */
export const storagePrefix = (apiBase: string): string => {
  let api = apiBase;
  try {
    api = new URL(apiBase).origin;
  } catch {
    // No address: no request gets anywhere
  }
  return `${STORAGE_PREFIX}${encodeURIComponent(api)}:`;
};
/** Stands for the conversation until the first send has an identity: its text is stored before anything else happens. */
export const FIRST = "first";

const EXPIRED_MS = 30 * 86_400_000;
const NOTHING_SEEN: Seen = {
  unread: 0,
  read: null,
  last: null,
  untold: 0,
  polledAt: 0,
  alerted: null,
  watcher: null,
  watchedUntil: 0,
};

/**
 * Whether this browser holds anything of Web chat with this API: a conversation, or a reset that is not finished.
 *
 * @param isOngoing only an accepted conversation, such a reset, or a text of which nobody knows if it arrived. Not what
 *   is left of a first message that was refused
 */
export const hasStoredChat = (storage: Storage, apiBase: string, isOngoing = false): boolean => {
  const prefix = storagePrefix(apiBase);
  const pattern = isOngoing ? /:(id:.*"accepted":true|revoke:|out:.*"(failure":null|resumes":true))/ : /^/;
  return Object.keys(storage).some((key) => key.startsWith(prefix) && pattern.test(key + storage.getItem(key)));
};

/**
 * What the tabs of one origin keep together. Each fact has a key of its own, so that two tabs that write different facts
 * at the same moment do not undo each other. What the browser refuses to store is kept in memory instead.
 *
 * Businesses can share a website. Everything here says whose it is (`Place`), and a secret or a text only ever goes to
 * the business it was meant for. What was stored without a scope belongs to its widget key. Another API has other keys.
 */
export class Store {
  /** The browser refused to store something: a reload loses the conversation. */
  blocked: boolean;
  /** What the browser did not take, and what it had in that place then: once that changes, another tab knows better. */
  private _memory = new Map<string, { text: string; instead: string | null }>();
  private _shared: SharedStorage | null;
  private _place: Place;
  private _prefix: string;

  constructor(shared: SharedStorage | null, place: Place, apiBase: string) {
    this._shared = shared;
    this._place = place;
    this._prefix = storagePrefix(apiBase);
    this.blocked = shared === null;
    this._keys("");
    this._nameScope();
  }

  /** @param current the conversation of this tab: stays ours when a tab with a newer widget key took it over */
  identity(current?: string): Identity | null {
    const identities = this._identities();
    const known = identities.find(({ id }) => id === current);
    if (known) return known;
    // Two can only be there after tabs with and without a scope started at the same moment: all choose the same one
    return identities.sort((a, b) => Number(!a.scope) - Number(!b.scope)).find(this._isOurs) ?? null;
  }

  saveIdentity({ id, secret, accepted }: Identity): void {
    const { scope: ours, widgetKey } = this._place;
    const known = this._identities().filter((other) => other.id === id);
    // An older API in this tab does not take the scope away that another tab knew
    const scope = ours ?? known.find((other) => other.scope)?.scope ?? null;
    const name = `id:${scope ?? widgetKey}`;
    const value = { id, secret, accepted, scope, widgetKey };
    const old = known
      .filter((other) => other.name !== name)
      .map((other) => ({ ...other, text: this._text(other.name) }));
    if (this._write(name, value)) return old.forEach((other) => this._remove(other.name));
    // Storage is full: it may fit in the place of the old one. If not, the old one is better than none
    for (const other of old) {
      this._remove(other.name);
      if (!this._write(name, value) && other.text) this._writeText(other.name, other.text);
    }
  }

  /**
   * Identities stored without a scope under another widget key: of this business, if its key was regenerated, or of
   * another one. With both scopes known there is no doubt, so nothing under another scope is ever in here.
   */
  strangers(): Identity[] {
    return this._identities().filter((identity) => !this._isOurs(identity) && !(this._place.scope && identity.scope));
  }

  /**
   * The API found the secret of `stranger` in this business: it goes on under our key.
   *
   * @returns false when another tab was faster: it adopted, reset or replaced it while the API was asked
   */
  adopt(stranger: Identity): boolean {
    if (this.identity() || !this.exists(stranger.id) || this.isBeingRevoked(stranger.id)) return false;
    this.saveIdentity({ ...stranger, accepted: true });
    return true;
  }

  /** Whether the other tabs can know of this conversation. Not if storage was full when it began. */
  isShared(conversation: string): boolean {
    const identity = this._identities().find(({ id }) => id === conversation);
    return Boolean(identity && this._memory.get(this._prefix + identity.name)?.instead !== null);
  }

  /** Is this conversation still stored, under whatever key? */
  exists(conversation: string): boolean {
    return this._identities().some(({ id }) => id === conversation);
  }

  pending(conversation: string): PendingSend[] {
    return this._keys(`out:${conversation}:`)
      .flatMap((key) => this._read<PendingSend & Place>(key) ?? [])
      .filter((send) => conversation !== FIRST || this._isOurs(send));
  }

  /** Also when it was written before the conversation had an identity. */
  pendingSend(conversation: string, id: string): PendingSend | null {
    return this._read<PendingSend>(`out:${conversation}:${id}`) ?? this._read<PendingSend>(`out:${FIRST}:${id}`);
  }

  savePending(conversation: string, send: PendingSend): void {
    const name = `out:${conversation}:${send.id}`;
    // A page that knows no scope leaves the one that was there
    const known = [this._place, this._read<Place>(name), this._read<Place>(`out:${FIRST}:${send.id}`)];
    const scope = [...known, this._identities().find(({ id }) => id === conversation)].find((place) => place?.scope);
    const value = { ...send, ...this._place, scope: scope?.scope ?? null };
    const wasStored = this._write(name, value);
    if (conversation === FIRST) return;
    this._remove(`out:${FIRST}:${send.id}`);
    // It may fit in the place of the first copy
    if (!wasStored) this._write(name, value);
  }

  removePending(conversation: string, id: string): void {
    this._remove(`out:${conversation}:${id}`);
    this._remove(`out:${FIRST}:${id}`);
  }

  seen(conversation: string): Seen {
    return { ...NOTHING_SEEN, ...this._read<Partial<Seen>>(`seen:${conversation}`) };
  }

  /** Whether `key` of the browser's storage is an unsent text of ours. */
  isPending(key: string): boolean {
    return key.startsWith(`${this._prefix}out:`);
  }

  saveSeen(conversation: string, change: Partial<Seen>): void {
    this._write(`seen:${conversation}`, { ...this.seen(conversation), ...change });
  }

  /** `forget`, and for a moment the reason: the other tabs that show the conversation have to tell their Visitor. */
  end(conversation: string, reason: End): void {
    this._write(`end:${conversation}`, reason);
    this.forget(conversation);
  }

  endOf(conversation: string): End | null {
    return this._read<End>(`end:${conversation}`);
  }

  forgetEnd(conversation: string): void {
    this._remove(`end:${conversation}`);
  }

  forgetSeen(conversation: string): void {
    this._remove(`seen:${conversation}`);
  }

  /** The conversation is over for this browser. Pending sends stay: their tabs still have to ask the Visitor. */
  forget(conversation: string): void {
    for (const { id, name } of this._identities()) if (id === conversation) this._remove(name);
    this.forgetSeen(conversation);
  }

  /**
   * Drops everything of this business but the secret, and keeps that only to revoke it. Makes room first: where storage
   * is full, the secret would not fit beside what it replaces.
   *
   * @param current the conversation of this tab
   */
  reset(current?: string): void {
    for (const { id } of this.pending(FIRST)) this._remove(`out:${FIRST}:${id}`);
    for (const { conversation, send } of this.orphans()) this.removePending(conversation, send.id);
    for (const { id, secret, name: identity, ...place } of this._identities()) {
      if (id !== current && !this._isOurs(place)) continue;
      for (const send of this._keys(`out:${id}:`)) this._remove(send);
      this._remove(`seen:${id}`);
      const wasStored = this.revokeLater(id, secret, place.scope);
      this._remove(identity);
      if (!wasStored) this.revokeLater(id, secret, place.scope);
    }
  }

  /** @param scope the one that the conversation was stored with, for a page that knows none */
  revokeLater(conversation: string, secret: string, scope: string | null = null): boolean {
    const ours = this._place;
    return this._write(`revoke:${ours.widgetKey}:${ours.scope ?? scope ?? ""}:${conversation}`, secret);
  }

  /** Secrets that the API still has to revoke, of this business only. */
  revocations(): { id: string; secret: string }[] {
    return this._keys("revoke:").flatMap((name) => {
      const [, widgetKey, scope, id] = name.split(":") as [string, string, string, string];
      const secret = this._isOurs({ widgetKey, scope: scope || null }) ? this._read<string>(name) : null;
      return secret ? { id, secret } : [];
    });
  }

  /** Tells a reset from a conversation that ended, and from a website that cleared its storage. */
  isBeingRevoked(conversation: string): boolean {
    return this._keys("revoke:").some((name) => name.endsWith(`:${conversation}`));
  }

  /** Only under the lock for the identity: the next one may be in the place of this one, and not be visible yet. */
  revoked(conversation: string): void {
    for (const { id, name } of this._identities(true)) if (id === conversation) this._remove(name);
    this.forgetSeen(conversation);
    for (const name of this._keys("revoke:")) if (name.endsWith(`:${conversation}`)) this._remove(name);
  }

  /**
   * Sends to this business in conversations that ended while their tab was gone: nobody has given their text back to the
   * Visitor. A reset leaves none.
   */
  orphans(): { conversation: string; send: PendingSend }[] {
    const known = this._conversations();
    return this._keys("out:").flatMap((name) => {
      const conversation = name.split(":")[1]!;
      const send = known.has(conversation) ? null : this._read<PendingSend & Place>(name);
      return send && this._isOurs(send) ? [{ conversation, send }] : [];
    });
  }

  /** Removes what nobody comes back for: the read state of conversations that are over, and texts that are too old. */
  tidy(now: number): void {
    const known = this._conversations();
    for (const name of this._keys("seen:")) if (!known.has(name.split(":")[1]!)) this._remove(name);
    for (const name of this._keys("end:")) this._remove(name);
    for (const name of this._keys("out:")) {
      const conversation = name.split(":")[1]!;
      const isWaiting = known.has(conversation) && conversation !== FIRST;
      if (!isWaiting && now - (this._read<PendingSend>(name)?.at ?? 0) > EXPIRED_MS) this._remove(name);
    }
  }

  /** What this widget key stored before the API told the scope gets it now, and so survives a new key. */
  private _nameScope(): void {
    const { scope, widgetKey } = this._place;
    if (!scope) return;
    const identities = this._identities();
    const unnamed = identities.find((other) => !other.scope && other.widgetKey === widgetKey);
    if (unnamed && !identities.some((other) => other.scope === scope)) this.saveIdentity(unnamed);
    for (const name of this._keys(`revoke:${widgetKey}::`)) {
      const secret = this._read<string>(name);
      if (secret && this._write(name.replace("::", `:${scope}:`), secret)) this._remove(name);
    }
  }

  private _isOurs = (other: Place): boolean => {
    const { scope, widgetKey } = this._place;
    return scope && other.scope ? other.scope === scope : other.widgetKey === widgetKey;
  };

  /**
   * Without those that a reset took: a tab that had not heard of it yet can have written its identity once more.
   *
   * @param isRaw with them
   */
  private _identities(isRaw = false): (Identity & Place & { name: string })[] {
    return this._keys("id:").flatMap((name) => {
      const identity = this._read<Identity & Partial<Place>>(name);
      if (!identity || (!isRaw && this.isBeingRevoked(identity.id))) return [];
      return { ...identity, scope: identity.scope ?? null, widgetKey: identity.widgetKey ?? name.slice(3), name };
    });
  }

  private _conversations(): Set<string> {
    return new Set([FIRST, ...this._identities().map(({ id }) => id)]);
  }

  private _keys(start: string): string[] {
    let shared: string[] = [];
    try {
      shared = this._shared?.keys() ?? [];
    } catch {
      this.blocked = true;
    }
    return [...new Set([...this._memory.keys(), ...shared])]
      .filter((key) => key.startsWith(this._prefix + start) && this._textOf(key) !== null)
      .map((key) => key.slice(this._prefix.length));
  }

  private _text(name: string): string | null {
    return this._textOf(this._prefix + name);
  }

  private _textOf(key: string): string | null {
    let shared: string | null = null;
    try {
      shared = this._shared?.get(key) ?? null;
    } catch {
      this.blocked = true;
    }
    const memory = this._memory.get(key);
    if (!memory) return shared;
    // Something that only this tab ever had stays, whatever another one puts in its place later
    if (memory.instead === null || memory.instead === shared) return memory.text;
    this._memory.delete(key);
    return shared;
  }

  private _read<T>(name: string): T | null {
    try {
      const text = this._text(name);
      return text ? (JSON.parse(text) as T) : null;
    } catch {
      return null;
    }
  }

  /** @returns whether the browser took it. If not, it is in the memory of this tab. */
  private _write(name: string, value: unknown): boolean {
    return this._writeText(name, JSON.stringify(value));
  }

  private _writeText(name: string, text: string): boolean {
    const key = this._prefix + name;
    let shared: string | null = null;
    const isOnlyOurs = this._memory.get(key)?.instead === null;
    try {
      if (!this._shared) throw new Error("no storage");
      shared = this._shared.get(key);
      if (isOnlyOurs && shared !== null) throw new Error("taken by another tab");
      this._shared.set(key, text);
      this._memory.delete(key);
      return true;
    } catch {
      this.blocked = true;
      this._memory.set(key, { text, instead: isOnlyOurs ? null : shared });
      return false;
    }
  }

  private _remove(name: string): void {
    const key = this._prefix + name;
    const memory = this._memory.get(key);
    this._memory.delete(key);
    try {
      const isTheirs = memory?.instead === null && this._shared?.get(key) != null;
      if (!isTheirs) this._shared?.remove(key);
    } catch {
      this.blocked = true;
    }
  }
}
