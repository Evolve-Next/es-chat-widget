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

  #ports: Ports;
  #api: VisitorApi;
  #store: Store;
  #scope: Scope;
  #host: OutboxHost;
  #tab: string;
  #conversation: string | null = null;
  #running = false;
  #halted = false;
  #wake: (() => void) | null = null;
  #last = 0;
  /** What was in storage once. When it is missing there, another tab finished it. */
  #saved = new Set<string>();
  #stopWatching = () => {};

  constructor(options: { ports: Ports; api: VisitorApi; store: Store; scope: Scope; host: OutboxHost; tab: string }) {
    this.#ports = options.ports;
    this.#api = options.api;
    this.#store = options.store;
    this.#scope = options.scope;
    this.#host = options.host;
    this.#tab = options.tab;
  }

  add(id: string, submission: Submission, context: OutgoingRequest["context"] = {}): void {
    // Later than any send before it, also within the same millisecond
    this.#last = Math.max(this.#last + 1, this.#ports.clock.now());
    const send: Outgoing = {
      id,
      submission,
      context,
      at: this.#last,
      isStart: false,
      failure: null,
      resumes: false,
      owner: this.#tab,
      leaseUntil: this.#ports.clock.now() + LEASE_MS,
      accepted: null,
    };
    this.sends.push(send);
    this.#save(send);
    void this.#run();
  }

  /** The conversation has an identity now: share the sends with the other tabs, and take over what lies there. */
  join(conversation: string): void {
    this.#conversation = conversation;
    for (const send of this.sends) this.#save(send);
    this.look();
  }

  /** Reads what other tabs did: sent, retried, discarded, or left behind. */
  look(): void {
    this.#refresh();
    void this.#run();
    this.#watchLeases();
  }

  /** The connection may be better now: do not wait any longer, and send again what nobody answered. */
  resume(): void {
    for (const send of this.sends) {
      if (send.failure && send.resumes && this.#mayTake(send)) this.#reopen(send);
    }
    this.#wake?.();
    void this.#run();
  }

  retry(id: string): void {
    const send = this.sends.find((candidate) => candidate.id === id);
    if (!send || !canRetry(send)) return;
    this.#reopen(send);
    void this.#run();
  }

  discard(id: string): void {
    const send = this.sends.find((candidate) => candidate.id === id);
    if (!send?.failure) return;
    this.#drop(send);
  }

  /** The API accepted these: their messages are in the conversation. */
  settle(isKnown: (send: Outgoing) => boolean): void {
    for (const send of this.sends.filter(isKnown)) this.#drop(send);
  }

  /**
   * The texts that were never accepted and are this tab's to give back. Empties the outbox. After a reset in another tab
   * there are none: it took them out of storage.
   */
  takeDrafts(): string[] {
    this.#refresh();
    const mine = this.sends.filter((send) => !send.accepted && this.#mayTake(send));
    for (const send of mine) this.#drop(send);
    this.sends = [];
    return mine.flatMap(({ submission }) => (submission.type === "text" ? submission.text.body : []));
  }

  /** The page is going away: let the next page, or another tab, continue at once. */
  release(): void {
    for (const send of this.sends) {
      if (send.owner !== this.#tab || send.accepted || !this.#isStored(send)) continue;
      send.leaseUntil = 0;
      this.#save(send);
    }
  }

  /** Web chat is over for this page. What was not sent stays, for a page where it is back. */
  halt(code: string): void {
    this.#halted = true;
    for (const send of this.sends) if (!send.accepted && send.owner === this.#tab) this.#fail(send, code);
  }

  #isStored(send: Outgoing): boolean {
    return this.#conversation !== null && this.#store.pendingSend(this.#conversation, send.id) !== null;
  }

  #refresh(): void {
    if (!this.#conversation) return;
    const stored = new Map(this.#store.pending(this.#conversation).map((send) => [send.id, send]));
    this.sends = this.sends.filter((send) => send.accepted || !this.#saved.has(send.id) || stored.has(send.id));
    for (const theirs of stored.values()) {
      const known = this.sends.find((send) => send.id === theirs.id);
      if (!known) this.sends.push({ ...theirs, accepted: null });
      else if (theirs.owner !== this.#tab && !known.accepted) Object.assign(known, theirs);
      this.#saved.add(theirs.id);
    }
    this.sends.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  }

  #mayTake(send: PendingSend): boolean {
    return send.owner === this.#tab || send.leaseUntil <= this.#ports.clock.now();
  }

  #reopen(send: Outgoing): void {
    // Refused as a start, not lost: by now the conversation may exist
    if (!send.resumes) send.isStart = false;
    send.failure = null;
    send.resumes = false;
    send.owner = this.#tab;
    send.leaseUntil = this.#ports.clock.now() + LEASE_MS;
    this.#save(send);
    this.#host.changed();
  }

  #drop(send: Outgoing): void {
    this.sends = this.sends.filter((other) => other !== send);
    if (this.#conversation) this.#store.removePending(this.#conversation, send.id);
    this.#host.changed();
  }

  /** Only text outlives the page: an attachment lives in the memory of its tab, and a choice can be made again. */
  #save(send: Outgoing): void {
    if (!this.#conversation || send.submission.type !== "text") return;
    const { accepted: _, ...pending } = send;
    this.#store.savePending(this.#conversation, pending);
    this.#saved.add(send.id);
  }

  /** Looks again when a tab has not come back to its send in time. One whose time is up waits in our own line already. */
  #watchLeases(): void {
    this.#stopWatching();
    const leases = this.sends
      .filter((send) => !send.failure && !send.accepted && !this.#mayTake(send))
      .map((send) => send.leaseUntil);
    if (!leases.length) return;
    this.#stopWatching = this.#scope.after(Math.min(...leases) - this.#ports.clock.now(), () => this.look());
  }

  /**
   * Makes `send` this tab's own until the lease ends.
   *
   * @returns false when another tab sends it, has sent it, or gave it up
   */
  async #claim(send: Outgoing, leaseMs: number): Promise<boolean> {
    const conversation = this.#conversation;
    if (!conversation || send.submission.type !== "text") return true;
    const claim = () => {
      const stored = this.#store.pendingSend(conversation, send.id);
      if (!stored) return false;
      if (!this.#mayTake(stored)) {
        Object.assign(send, stored);
        return false;
      }
      send.owner = this.#tab;
      send.leaseUntil = this.#ports.clock.now() + leaseMs;
      this.#save(send);
      return true;
    };
    const { exclusive } = this.#ports;
    // Without locks two tabs may both send it. The API then answers both alike and stores it once
    return this.#scope.settle(exclusive ? exclusive(`es-webchat:${conversation}`, claim) : Promise.resolve(claim()));
  }

  async #run(): Promise<void> {
    if (this.#running || this.#halted) return;
    this.#running = true;
    for (let next; (next = this.sends.find((send) => !send.failure && !send.accepted && this.#mayTake(send))); ) {
      await this.#deliver(next);
    }
    this.#running = false;
  }

  /** Sends one until it is accepted, refused, or somebody else's. */
  async #deliver(send: Outgoing): Promise<void> {
    let proof: string | null = null;
    for (let failures = 0; !send.failure; ) {
      // Comes before the wait for a connection: with an identity, the text is stored
      let identity = await this.#scope.settle(this.#host.identity());
      if (!("ok" in identity) && !this.#ports.page.state().online) {
        await this.#scope.settle(this.#online());
        identity = await this.#scope.settle(this.#host.identity());
      }
      let answer: Answer<AcceptedAnswer>;
      if ("ok" in identity) {
        answer = identity;
      } else {
        if (!(await this.#claim(send, LEASE_MS))) {
          // Gone from storage: another tab finished it. The conversation will show the message
          if (send.owner === this.#tab) this.sends = this.sends.filter((other) => other !== send);
          this.#host.changed();
          return this.look();
        }
        if (!this.sends.includes(send) || send.failure) return;
        send.isStart ||= !identity.accepted;
        this.#save(send);
        const request = { client_message_id: send.id, ...send.submission, context: send.context };
        answer = await this.#scope.settle(
          send.isStart ? this.#api.start(identity.secret, request, proof) : this.#api.send(identity.secret, request),
        );
        if (!this.sends.includes(send) || send.failure) return;
      }

      if (answer.ok) {
        this.limitedUntil = 0;
        send.accepted = answer.value;
        if (this.#conversation) this.#store.removePending(this.#conversation, send.id);
        return this.#host.accepted(send);
      }
      switch (answer.verdict) {
        case "transient": {
          // A proof works once: the repeated request goes without, as it may have been accepted already
          proof = null;
          if (++failures > MAX_RETRIES) return this.#fail(send, answer.code, true);
          const wait = Math.max(backoff(failures, this.#ports.random), answer.retryAfterMs);
          if (answer.code === "MESSAGE_RATE_LIMITED") this.limitedUntil = this.#ports.clock.now() + wait;
          send.leaseUntil = this.#ports.clock.now() + wait + LEASE_MS;
          this.#save(send);
          this.#host.changed();
          await this.#pause(wait, answer.retryAfterMs);
          this.limitedUntil = 0;
          this.#host.changed();
          break;
        }
        case "verify":
          if (proof || !answer.siteKey) return this.#fail(send, "VERIFICATION_FAILED");
          send.leaseUntil = this.#ports.clock.now() + CHALLENGE_TIMEOUT_MS + LEASE_MS;
          this.#save(send);
          proof = await this.#prove(answer.siteKey);
          if (!proof) return this.#fail(send, "VERIFICATION_FAILED");
          break;
        case "unavailable":
          // The next ones would be refused as well
          for (const other of this.sends) {
            if (other !== send && !other.accepted && other.owner === this.#tab) this.#fail(other, answer.code);
          }
          this.#fail(send, answer.code);
          return this.#host.unavailable();
        case "expired":
        case "revoked":
        case "credential":
        case "hidden":
        case "update":
          return this.#host.over(answer);
        default:
          return this.#fail(send, answer.code);
      }
    }
  }

  #fail(send: Outgoing, code: string, resumes = false): void {
    if (send.failure) return;
    send.failure = code;
    send.resumes = resumes;
    send.leaseUntil = 0;
    if (this.sends.includes(send)) this.#save(send);
    this.#host.changed();
  }

  async #prove(siteKey: string): Promise<string | null> {
    this.verifying = true;
    this.#host.changed();
    const proof = await Promise.race([
      this.#scope.settle(this.#ports.challenge(siteKey)).catch(() => null),
      this.#scope.sleep(CHALLENGE_TIMEOUT_MS).then(() => null),
    ]);
    this.verifying = false;
    this.#host.changed();
    return proof;
  }

  /** Waits, but no longer than until the connection returns. The time that the API asked for always passes. */
  async #pause(ms: number, atLeastMs: number): Promise<void> {
    await this.#scope.sleep(atLeastMs);
    if (ms <= atLeastMs) return;
    await new Promise<void>((resolve) => {
      this.#wake = resolve;
      this.#scope.after(ms - atLeastMs, resolve);
    });
    this.#wake = null;
  }

  async #online(): Promise<void> {
    while (!this.#ports.page.state().online) {
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
    this.#wake = null;
  }
}
