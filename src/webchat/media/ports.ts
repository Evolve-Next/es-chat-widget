/** What files and voice notes need from their surroundings. `browser.ts` has the real ones, the tests have their own. */
import type { Conversation, Ports } from "../conversation";

/** The part of the conversation engine that files build on. */
export interface Chat extends Pick<Conversation, "getState" | "subscribe" | "send" | "checkAvailability"> {
  /**
   * The secret of the accepted conversation; null while there is none. True at this moment, also when another tab reset
   * or started one just now. A change of it is announced to the subscribers.
   */
  secret(): string | null;
}

export interface PutRequest {
  url: string;
  /** Exactly these. */
  headers: Record<string, string>;
  body: Blob;
  onProgress(sentBytes: number): void;
  signal: AbortSignal;
}

/** Writes a file into the storage. Resolves to the HTTP status, or to 0 when there was no answer. Never rejects. */
export type PutFile = (request: PutRequest) => Promise<number>;

/** `blob:` addresses, which keep their content in memory until they are revoked. */
export interface BlobUrls {
  create(content: Blob): string;
  revoke(url: string): void;
}

export interface Microphone {
  /** Ends the access: the browser's recording sign goes out. */
  release(): void;
  /** @returns a recorder that has started. Throws when the browser cannot. */
  record(type: string, events: RecorderEvents): { stop(): void };
}

export interface RecorderEvents {
  /** A piece of the recording, about every second, and the rest when it stops. */
  data(piece: Blob): void;
  /** After the last piece: on request, or because the microphone went away. */
  stopped(): void;
  failed(): void;
}

export interface VoicePort {
  /** Whether this browser can record in this format. False for every format: it cannot record at all. */
  supports(type: string): boolean;
  /** Asks the Visitor for permission. Rejects with the browser's `DOMException`. */
  openMicrophone(): Promise<Microphone>;
}

export interface MediaPorts extends Pick<Ports, "clock" | "random" | "randomBytes" | "fetch"> {
  put: PutFile;
  voice: VoicePort;
  urls: BlobUrls;
}
