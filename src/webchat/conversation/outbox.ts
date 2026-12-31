import type { AcceptedAnswer, Failure, Submission } from "../contract/visitor";
import type { Answer, OutgoingRequest, VisitorApi } from "../contract/visitor-api";
import { outgoingRequest } from "../contract/visitor-api";
import { backoff, MAX_RETRIES } from "./backoff";
import type { Capabilities } from "./message";
import type { Ports } from "./ports";
import type { Scope } from "./scope";
import { Pause } from "./scope";
import type { Identity, PendingSend, Store } from "./store";
import { FIRST, leaseLeft } from "./store";

/** Other tabs take over a send when its own tab has not touched it for this long. */
const LEASE_MS = 30_000;
const RENEW_MS = 20_000;
const CHALLENGE_TIMEOUT_MS = 60_000;

/** The API said no to a send, and may say yes to the same one later. */
const REPEATABLE = new Set([
  "CHAT_UNAVAILABLE",
  "VERIFICATION_FAILED",
  "CHANNEL_DISABLED",
  "ORIGIN_NOT_ALLOWED",
  "WIDGET_UPDATE_REQUIRED",
]);

export interface Outgoing extends PendingSend {
  /** Set once the API accepted it. It stays here until the message shows up in the conversation itself. */
  accepted: AcceptedAnswer | null;
}

export const canRetry = (send: Outgoing): boolean =>
  send.failure !== null && (send.resumes || REPEATABLE.has(send.failure));

const inOrder = (a: PendingSend, b: PendingSend) => a.at - b.at || (a.id < b.id ? -1 : 1);
export const textOf = (submission: Submission): string[] => (submission.type === "text" ? [submission.text.body] : []);

export interface OutboxHost {
  /** The identity to send under. Makes one if there is none. */
  identity(): Promise<Identity | Failure>;
  accepted(send: Outgoing): void;
  /** The conversation is over, or Web chat is. The host closes or halts this outbox. */
  over(failure: Failure): void;
  unavailable(): Capabilities;
  /** Sends of ours that somebody took out of storage: another tab that finished them, or the website. */
  missing(sends: Outgoing[]): void;
  changed(): void;
}

/**
 * Sends what the Visitor wrote, one after the other, until each send is accepted or refused.
 *
 * One outbox serves one conversation, from before its first message. A send is saved before it goes out, and a tab
 * claims it before each attempt, so that after a reload, or when a tab is gone, another one finishes it.
 */
export class Outbox {
  /** In the order in which the Visitor sent them, of all tabs. */
  sends: Outgoing[] = [];
  /** The API takes no more messages until then. 0: no limit. */
  limitedUntil = 0;
  verifying = false;

  private _ports: Ports;
  private _api: VisitorApi;
  private _store: Store;
  private _scope: Scope;
  private _host: OutboxHost;
  private _tab: string;
  private _conversation = FIRST;
  private _running = false;
  private _halted = false;
  /** Between `release` and `resume`: this page touches no send, as the next one may have it by now. */
  private _left = false;
  private _connection: Pause;
  private _retry: Pause;
  private _last = 0;
  /** What was in storage once. When it is missing there, another tab finished it. */
  private _saved = new Set<string>();
  private _stopWatching = () => {};
  private _stopRenewing = () => {};

  constructor(options: { ports: Ports; api: VisitorApi; store: Store; scope: Scope; host: OutboxHost; tab: string }) {
    this._ports = options.ports;
    this._api = options.api;
    this._store = options.store;
    this._scope = options.scope;
    this._host = options.host;
    this._tab = options.tab;
    this._connection = new Pause(this._scope);
    this._retry = new Pause(this._scope);
  }

  add(id: string, submission: Submission, context: OutgoingRequest["context"] = {}): void {
    // Later than any send before it, also within the same millisecond
    this._last = Math.max(this._last + 1, this._ports.clock.now());
    const send: Outgoing = {
      id,
      submission,
      context,
      at: this._last,
      isStart: false,
      failure: null,
      resumes: false,
      owner: this._tab,
      ...this._lease(),
      accepted: null,
    };
    this.sends.push(send);
    this._save(send);
    void this._run();
  }

  /** The conversation has an identity now: our sends go there, and we take over what lies there. */
  join(conversation: string): void {
    this._conversation = conversation;
    this._refresh(true);
    for (const send of this.sends) if (send.owner === this._tab) this._save(send);
    this.look();
  }

  /** Reads what other tabs did: sent, retried, discarded, or left behind. */
  look(): void {
    this._refresh();
    void this._run();
    this._watchLeases();
  }

  /**
   * Somebody is here again: send again what nobody answered.
   *
   * @param isBackOnline then the wait before a retry has lost its reason too. The time that the API asked for passes
   */
  resume(isBackOnline = false): void {
    this._left = false;
    for (const send of this.sends) {
      if (send.failure && send.resumes && this._mayTake(send)) this._reopen(send);
    }
    if (isBackOnline) this._retry.wake();
    this._connection.wake();
    void this._run();
  }

  retry(id: string): void {
    const send = this.sends.find((candidate) => candidate.id === id);
    if (!send || !canRetry(send)) return;
    this._reopen(send);
    void this._run();
  }

  discard(id: string): void {
    const send = this.sends.find((candidate) => candidate.id === id);
    if (!send?.failure) return;
    this._drop(send);
  }

  /** The API accepted these: their messages are in the conversation. */
  settle(isKnown: (send: Outgoing) => boolean): void {
    for (const send of this.sends.filter(isKnown)) this._drop(send);
  }

  /**
   * The conversation is over. Empties the outbox and gives back what was never accepted: `drafts` are for this tab to
   * offer to the Visitor. `missing` were ours too, and are no longer in storage: see `OutboxHost.missing`.
   */
  takeDrafts(): { drafts: string[]; missing: Outgoing[] } {
    const stored = this._store.pending(this._conversation).sort(inOrder);
    const missing = this._missing(stored);
    const drafts = stored.filter((send) => send.owner === this._tab);
    for (const send of drafts) this._store.removePending(this._conversation, send.id);
    this.sends = [];
    return { drafts: drafts.flatMap(({ submission }) => textOf(submission)), missing };
  }

  /**
   * The page is going away: let the next page, or another tab, continue at once. The browser ends our request now, and
   * that must not start a wait of ours for the next attempt.
   */
  release(): void {
    this._left = true;
    for (const send of this.sends) {
      if (send.owner !== this._tab || send.accepted || !this._isStored(send)) continue;
      send.leaseUntil = 0;
      this._save(send);
    }
  }

  /** Web chat is over for this page. What was not sent stays, for a page where it is back. */
  halt(code: string): void {
    this._halted = true;
    for (const send of this.sends) if (!send.accepted && send.owner === this._tab) this._fail(send, code);
  }

  private _isStored(send: Outgoing): boolean {
    return this._store.pendingSend(this._conversation, send.id) !== null;
  }

  /** @param isOnlyOurs no other tab knows the conversation: what is gone from storage was not finished by one */
  private _refresh(isOnlyOurs = !this._store.isShared(this._conversation)): void {
    const first = this._conversation === FIRST ? [] : this._store.pending(FIRST);
    const stored = [...first, ...this._store.pending(this._conversation)];
    const missing = isOnlyOurs ? this._missing(stored) : [];
    const ids = new Set(stored.map(({ id }) => id));
    this.sends = this.sends.filter((send) => send.accepted || !this._saved.has(send.id) || ids.has(send.id));
    for (const theirs of stored) {
      const known = this.sends.find((send) => send.id === theirs.id);
      if (!known) {
        const send = { ...theirs, accepted: null };
        this.sends.push(send);
        if (this._mayTake(send)) this._takeOver(send);
      } else if (theirs.owner !== this._tab && !known.accepted) {
        Object.assign(known, theirs);
        if (this._isOpen(known) && this._mayTake(known)) this._takeOver(known);
      }
      this._saved.add(theirs.id);
    }
    this.sends.sort(inOrder);
    if (missing.length) this._host.missing(missing);
  }

  /**
   * Its page is gone, or asleep. Somebody has to answer for the text, also while there is no connection: should the
   * website clear the storage, nobody else would give it back. Who sends it is decided later, by `_claim`.
   */
  private _takeOver(send: Outgoing): void {
    send.owner = this._tab;
    if (!send.failure) Object.assign(send, this._lease());
    this._save(send);
  }

  /** While this tab lives, the others leave its sends alone, however long the wait for a connection is. */
  private _renew(): void {
    this._stopRenewing();
    const ours = this.sends.filter((send) => this._isOpen(send) && send.owner === this._tab);
    if (!ours.length) return;
    for (const send of ours) {
      if (leaseLeft(send, this._ports.clock.now()) > LEASE_MS - RENEW_MS || !this._isStored(send)) continue;
      Object.assign(send, this._lease());
      this._save(send);
    }
    this._stopRenewing = this._scope.after(RENEW_MS, () => this._renew());
  }

  private _missing(stored: PendingSend[]): Outgoing[] {
    const ids = new Set(stored.map(({ id }) => id));
    return this.sends.filter(
      (send) => send.owner === this._tab && !send.accepted && this._saved.has(send.id) && !ids.has(send.id),
    );
  }

  private _mayTake(send: PendingSend): boolean {
    return send.owner === this._tab || !leaseLeft(send, this._ports.clock.now());
  }

  private _lease(ms = LEASE_MS): Pick<PendingSend, "leasedAt" | "leaseUntil"> {
    const now = this._ports.clock.now();
    return { leasedAt: now, leaseUntil: now + ms };
  }

  private _reopen(send: Outgoing): void {
    // Refused as a start, not lost: by now the conversation may exist
    if (!send.resumes) send.isStart = false;
    send.failure = null;
    send.resumes = false;
    send.owner = this._tab;
    Object.assign(send, this._lease());
    this._save(send);
    this._host.changed();
  }

  private _drop(send: Outgoing): void {
    this.sends = this.sends.filter((other) => other !== send);
    this._store.removePending(this._conversation, send.id);
    this._host.changed();
  }

  /** Only text outlives the page: an attachment lives in the memory of its tab, and a choice can be made again. */
  private _save(send: Outgoing): void {
    if (send.submission.type !== "text") return;
    this._store.savePending(this._conversation, send);
    this._saved.add(send.id);
  }

  /** Still to be sent, by this page. False after a halt, or when it was settled while we waited for something. */
  private _isOpen(send: Outgoing): boolean {
    return !this._left && !this._halted && !send.failure && !send.accepted && this.sends.includes(send);
  }

  /** Looks again when a tab has not come back to its send in time. One whose time is up waits in our own line already. */
  private _watchLeases(): void {
    this._stopWatching();
    const leases = this.sends
      .filter((send) => !send.failure && !send.accepted && !this._mayTake(send))
      .map((send) => leaseLeft(send, this._ports.clock.now()));
    if (!leases.length) return;
    this._stopWatching = this._scope.after(Math.min(...leases), () => this.look());
  }

  /**
   * Makes `send` this tab's own until the lease ends.
   *
   * @returns false when another tab sends it, has sent it, or gave it up
   */
  private async _claim(send: Outgoing): Promise<boolean> {
    const conversation = this._conversation;
    if (send.submission.type !== "text") return true;
    const claim = () => {
      if (!this._isOpen(send)) return false;
      const stored = this._store.pendingSend(conversation, send.id);
      if (!stored) return false;
      if (!this._mayTake(stored)) {
        Object.assign(send, stored);
        return false;
      }
      send.owner = this._tab;
      Object.assign(send, this._lease());
      this._save(send);
      return true;
    };
    const { exclusive } = this._ports;
    // Without locks two tabs may both send it. The API then answers both alike and stores it once
    return this._scope.settle(exclusive ? exclusive(`es-webchat:${conversation}`, claim) : Promise.resolve(claim()));
  }

  private async _run(): Promise<void> {
    this._renew();
    if (this._running || this._halted) return;
    this._running = true;
    for (let next; (next = this.sends.find((send) => this._isOpen(send) && this._mayTake(send)));) {
      await this._deliver(next);
    }
    this._running = false;
  }

  /** Sends one until it is accepted, refused, or somebody else's. */
  private async _deliver(send: Outgoing): Promise<void> {
    if (send.retry) {
      const remaining = leaseLeft(send.retry, this._ports.clock.now());
      if (remaining) await this._scope.sleep(remaining);
      send.retry = null;
    }
    let proof: string | null = null;
    for (let failures = 0; this._isOpen(send);) {
      if (!this._ports.page.state().online) {
        await this._connection.sleep(Infinity);
        continue;
      }
      const identity = await this._scope.settle(this._host.identity());
      if (!this._isOpen(send)) return;
      let answer: Answer<AcceptedAnswer>;
      if ("ok" in identity) {
        answer = identity;
      } else {
        const isOurs = await this._claim(send);
        if (!this._isOpen(send)) return;
        if (!isOurs) {
          // Gone from storage. If another tab finished it, the conversation will show the message
          if (send.owner === this._tab) {
            this.sends = this.sends.filter((other) => other !== send);
            this._host.missing([send]);
          }
          this._host.changed();
          return this.look();
        }
        send.isStart ||= !identity.accepted;
        this._save(send);
        const request = outgoingRequest(send.id, send.submission, send.context);
        answer = await this._scope.settle(
          send.isStart ? this._api.start(identity.secret, request, proof) : this._api.send(identity.secret, request),
        );
        if (!this._isOpen(send)) return;
      }

      if (answer.ok) {
        this.limitedUntil = 0;
        send.accepted = answer.value;
        this._store.removePending(this._conversation, send.id);
        return this._host.accepted(send);
      }
      switch (answer.verdict) {
        case "transient": {
          // A proof works once: the repeated request goes without, as it may have been accepted already
          proof = null;
          send.retry = answer.retryAfterMs ? this._lease(answer.retryAfterMs) : null;
          if (++failures > MAX_RETRIES) return this._fail(send, answer.code, true);
          const wait = Math.max(backoff(failures, this._ports.random), answer.retryAfterMs);
          if (answer.code === "MESSAGE_RATE_LIMITED") this.limitedUntil = this._ports.clock.now() + wait;
          Object.assign(send, this._lease(wait + LEASE_MS));
          this._save(send);
          this._host.changed();
          await this._retry.sleep(wait, answer.retryAfterMs);
          send.retry = null;
          this.limitedUntil = 0;
          this._host.changed();
          break;
        }
        case "verify":
          if (proof || !answer.siteKey) return this._fail(send, "VERIFICATION_FAILED");
          Object.assign(send, this._lease(CHALLENGE_TIMEOUT_MS + LEASE_MS));
          this._save(send);
          proof = await this._prove(answer.siteKey);
          if (!proof) return this._fail(send, "VERIFICATION_FAILED");
          break;
        case "unavailable": {
          const { canReact, canSubmitCsat } = this._host.unavailable();
          for (const other of this.sends) {
            const { submission } = other;
            if (submission.type === "reaction" && canReact) continue;
            if (submission.type === "interactive" && submission.interactive.type === "csat_reply" && canSubmitCsat)
              continue;
            if (other !== send && !other.accepted && other.owner === this._tab) this._fail(other, answer.code);
          }
          return this._fail(send, answer.code);
        }
        case "expired":
        case "revoked":
        case "credential":
        case "hidden":
        case "update":
          return this._host.over(answer);
        default:
          return this._fail(send, answer.code);
      }
    }
  }

  private _fail(send: Outgoing, code: string, resumes = false): void {
    if (send.failure) return;
    send.failure = code;
    send.resumes = resumes;
    send.leaseUntil = 0;
    if (this.sends.includes(send)) this._save(send);
    this._host.changed();
  }

  private async _prove(siteKey: string): Promise<string | null> {
    this.verifying = true;
    this._host.changed();
    const proof = await Promise.race([
      this._scope.settle(this._ports.challenge(siteKey)).catch(() => null),
      this._scope.sleep(CHALLENGE_TIMEOUT_MS).then(() => null),
    ]);
    this.verifying = false;
    this._host.changed();
    return proof;
  }
}
