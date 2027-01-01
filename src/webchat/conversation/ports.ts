/** Everything the conversation needs from its surroundings. `browser.ts` has the real ones, the tests have their own. */
import type { Failure, VisitorContext, VisitorFrame } from "../contract/visitor";

export interface Clock {
  /** Milliseconds since 1970: tabs compare these through storage. */
  now(): number;
  /** @returns a function that cancels the call */
  after(ms: number, run: () => void): () => void;
}

/** `localStorage` or alike: seen by every tab of this origin, and by nobody else. Any call may throw. */
export interface SharedStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  keys(): string[];
  /** Another tab changed something of Web chat, or cleared everything: then without a key. */
  onChange(listener: (key: string | null) => void): () => void;
}

/**
 * Runs `task` while no other tab runs one under the same name. The next one sees in storage what this one wrote there,
 * which a lock alone does not promise.
 */
export type Exclusive = <T>(name: string, task: () => T) => Promise<T>;

export interface PageState {
  visible: boolean;
  online: boolean;
}

export interface PagePort {
  state(): PageState;
  /** Visibility, connectivity, or the page came back from the browser's back/forward cache. */
  onChange(listener: () => void): () => void;
  /** The page is going away. */
  onLeave(listener: () => void): () => void;
  /** Where the Visitor came from and landed. Nothing that `current` has. */
  firstContact(): VisitorContext;
  /** Where the Visitor is now. */
  current(): VisitorContext;
}

export interface SocketEvents {
  connected(): void;
  /** One frame, exactly as received. */
  frame(frame: unknown): void;
  /** The connection was refused, or could not be made. Follows no `connected`. */
  refused(failure: Failure): void;
  /**
   * The connection was there and is gone.
   *
   * @param isReplaced the API ended it, for a newer tab. Otherwise it broke
   */
  lost(isReplaced: boolean): void;
}

export interface LiveSocket {
  send(frame: VisitorFrame): void;
  /** No event comes after this. */
  close(): void;
}

/** One attempt to connect. The conversation decides when to try again. */
export type OpenSocket = (secret: string, events: SocketEvents) => LiveSocket;

/** Checks that the Visitor is a person. Resolves to a proof for one use, rejects when there is none. */
export type Challenge = (siteKey: string) => Promise<string>;

export interface Ports {
  clock: Clock;
  /** From 0 up to 1: only spreads retries. */
  random(): number;
  /** From a cryptographic source: makes the secret. */
  randomBytes(count: number): Uint8Array;
  /** null when the browser gives no access to it. */
  storage: SharedStorage | null;
  /** null when the browser has no locks. */
  exclusive: Exclusive | null;
  page: PagePort;
  fetch: typeof fetch;
  openSocket: OpenSocket;
  challenge: Challenge;
}
