import type { AcceptedAnswer, Failure, Submission } from "../contract/visitor";
import type { Answer, OutgoingRequest, VisitorApi } from "../contract/visitor-api";
import { backoff, MAX_RETRIES } from "./backoff";
import type { Ports } from "./ports";
import type { Scope } from "./scope";
import type { Identity, PendingSend, Store } from "./store";

/** Other tabs take over a send when its own tab has not touched it for this long. */
const LEASE_MS = 30_000;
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

export interface OutboxHost {
  /** The identity to send under. Makes one if there is none. */
  identity(): Promise<Identity | Failure>;
  accepted(send: Outgoing): void;
  /** The conversation is over, or Web chat is. The host closes or halts this outbox. */
  over(failure: Failure): void;
  unavailable(): void;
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
  private _conversation: string | null = null;
  private _running = false;
  private _halted = false;
  private _wake: (() => void) | null = null;
  private _last = 0;
  /** What was in storage once. When it is missing there, another tab finished it. */
  private _saved = new Set<string>();
  private _stopWatching = () => {};

  constructor(options: { ports: Ports; api: VisitorApi; store: Store; scope: Scope; host: OutboxHost; tab: string }) {
    this._ports = options.ports;
    this._api = options.api;
    this._store = options.store;
    this._scope = options.scope;
    this._host = options.host;
    this._tab = options.tab;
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
      leaseUntil: this._ports.clock.now() + LEASE_MS,
      accepted: null,
    };
    this.sends.push(send);
    this._save(send);
    void this._run();
  }

  /** The conversation has an identity now: share the sends with the other tabs, and take over what lies there. */
  join(conversation: string): void {
    this._conversation = conversation;
    for (const send of this.sends) this._save(send);
    this.look();
  }

  /** Reads what other tabs did: sent, retried, discarded, or left behind. */
  look(): void {
    this._refresh();
    void this._run();
    this._watchLeases();
  }

  /** The connection may be better now: do not wait any longer, and send again what nobody answered. */
  resume(): void {
    for (const send of this.sends) {
      if (send.failure && send.resumes && this._mayTake(send)) this._reopen(send);
    }
    this._wake?.();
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
   * The texts that were never accepted and are this tab's to give back. Empties the outbox. After a reset in another tab
   * there are none: it took them out of storage.
   */
  takeDrafts(): string[] {
    this._refresh();
    const mine = this.sends.filter((send) => !send.accepted && this._mayTake(send));
    for (const send of mine) this._drop(send);
    this.sends = [];
    return mine.flatMap(({ submission }) => (submission.type === "text" ? submission.text.body : []));
  }

  /** The page is going away: let the next page, or another tab, continue at once. */
  release(): void {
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
    return this._conversation !== null && this._store.pendingSend(this._conversation, send.id) !== null;
  }

  private _refresh(): void {
    if (!this._conversation) return;
    const stored = new Map(this._store.pending(this._conversation).map((send) => [send.id, send]));
    this.sends = this.sends.filter((send) => send.accepted || !this._saved.has(send.id) || stored.has(send.id));
    for (const theirs of stored.values()) {
      const known = this.sends.find((send) => send.id === theirs.id);
      if (!known) this.sends.push({ ...theirs, accepted: null });
      else if (theirs.owner !== this._tab && !known.accepted) Object.assign(known, theirs);
      this._saved.add(theirs.id);
    }
    this.sends.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  }

  private _mayTake(send: PendingSend): boolean {
    return send.owner === this._tab || send.leaseUntil <= this._ports.clock.now();
  }

  private _reopen(send: Outgoing): void {
    // Refused as a start, not lost: by now the conversation may exist
    if (!send.resumes) send.isStart = false;
    send.failure = null;
    send.resumes = false;
    send.owner = this._tab;
    send.leaseUntil = this._ports.clock.now() + LEASE_MS;
    this._save(send);
    this._host.changed();
  }

  private _drop(send: Outgoing): void {
    this.sends = this.sends.filter((other) => other !== send);
    if (this._conversation) this._store.removePending(this._conversation, send.id);
    this._host.changed();
  }

  /** Only text outlives the page: an attachment lives in the memory of its tab, and a choice can be made again. */
  private _save(send: Outgoing): void {
    if (!this._conversation || send.submission.type !== "text") return;
    this._store.savePending(this._conversation, send);
    this._saved.add(send.id);
  }

  /** Looks again when a tab has not come back to its send in time. One whose time is up waits in our own line already. */
  private _watchLeases(): void {
    this._stopWatching();
    const leases = this.sends
      .filter((send) => !send.failure && !send.accepted && !this._mayTake(send))
      .map((send) => send.leaseUntil);
    if (!leases.length) return;
    this._stopWatching = this._scope.after(Math.min(...leases) - this._ports.clock.now(), () => this.look());
  }

  /**
   * Makes `send` this tab's own until the lease ends.
   *
   * @returns false when another tab sends it, has sent it, or gave it up
   */
  private async _claim(send: Outgoing, leaseMs: number): Promise<boolean> {
    const conversation = this._conversation;
    if (!conversation || send.submission.type !== "text") return true;
    const claim = () => {
      const stored = this._store.pendingSend(conversation, send.id);
      if (!stored) return false;
      if (!this._mayTake(stored)) {
        Object.assign(send, stored);
        return false;
      }
      send.owner = this._tab;
      send.leaseUntil = this._ports.clock.now() + leaseMs;
      this._save(send);
      return true;
    };
    const { exclusive } = this._ports;
    // Without locks two tabs may both send it. The API then answers both alike and stores it once
    return this._scope.settle(exclusive ? exclusive(`es-webchat:${conversation}`, claim) : Promise.resolve(claim()));
  }

  private async _run(): Promise<void> {
    if (this._running || this._halted) return;
    this._running = true;
    for (let next; (next = this.sends.find((send) => !send.failure && !send.accepted && this._mayTake(send)));) {
      await this._deliver(next);
    }
    this._running = false;
  }

  /** Sends one until it is accepted, refused, or somebody else's. */
  private async _deliver(send: Outgoing): Promise<void> {
    let proof: string | null = null;
    for (let failures = 0; !send.failure;) {
      // Comes before the wait for a connection: with an identity, the text is stored
      let identity = await this._scope.settle(this._host.identity());
      if (!("ok" in identity) && !this._ports.page.state().online) {
        await this._scope.settle(this._online());
        identity = await this._scope.settle(this._host.identity());
      }
      let answer: Answer<AcceptedAnswer>;
      if ("ok" in identity) {
        answer = identity;
      } else {
        if (!(await this._claim(send, LEASE_MS))) {
          // Gone from storage: another tab finished it. The conversation will show the message
          if (send.owner === this._tab) this.sends = this.sends.filter((other) => other !== send);
          this._host.changed();
          return this.look();
        }
        if (!this.sends.includes(send) || send.failure) return;
        send.isStart ||= !identity.accepted;
        this._save(send);
        const request = { client_message_id: send.id, ...send.submission, context: send.context };
        answer = await this._scope.settle(
          send.isStart ? this._api.start(identity.secret, request, proof) : this._api.send(identity.secret, request),
        );
        if (!this.sends.includes(send) || send.failure) return;
      }

      if (answer.ok) {
        this.limitedUntil = 0;
        send.accepted = answer.value;
        if (this._conversation) this._store.removePending(this._conversation, send.id);
        return this._host.accepted(send);
      }
      switch (answer.verdict) {
        case "transient": {
          // A proof works once: the repeated request goes without, as it may have been accepted already
          proof = null;
          if (++failures > MAX_RETRIES) return this._fail(send, answer.code, true);
          const wait = Math.max(backoff(failures, this._ports.random), answer.retryAfterMs);
          if (answer.code === "MESSAGE_RATE_LIMITED") this.limitedUntil = this._ports.clock.now() + wait;
          send.leaseUntil = this._ports.clock.now() + wait + LEASE_MS;
          this._save(send);
          this._host.changed();
          await this._pause(wait, answer.retryAfterMs);
          this.limitedUntil = 0;
          this._host.changed();
          break;
        }
        case "verify":
          if (proof || !answer.siteKey) return this._fail(send, "VERIFICATION_FAILED");
          send.leaseUntil = this._ports.clock.now() + CHALLENGE_TIMEOUT_MS + LEASE_MS;
          this._save(send);
          proof = await this._prove(answer.siteKey);
          if (!proof) return this._fail(send, "VERIFICATION_FAILED");
          break;
        case "unavailable":
          // The next ones would be refused as well
          for (const other of this.sends) {
            if (other !== send && !other.accepted && other.owner === this._tab) this._fail(other, answer.code);
          }
          this._fail(send, answer.code);
          return this._host.unavailable();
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

  /** Waits, but no longer than until the connection returns. The time that the API asked for always passes. */
  private async _pause(ms: number, atLeastMs: number): Promise<void> {
    await this._scope.sleep(atLeastMs);
    if (ms <= atLeastMs) return;
    await new Promise<void>((resolve) => {
      this._wake = resolve;
      this._scope.after(ms - atLeastMs, resolve);
    });
    this._wake = null;
  }

  private async _online(): Promise<void> {
    while (!this._ports.page.state().online) {
      await new Promise<void>((resolve) => {
        this._wake = resolve;
      });
    }
    this._wake = null;
  }
}
