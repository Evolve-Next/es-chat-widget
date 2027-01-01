/** HTTP calls of the Visitor API: paths, headers, envelope and time limit. */
import type { Clock } from "../conversation/ports";
import type {
  AcceptedAnswer,
  AvailabilityAnswer,
  ConversationAnswer,
  EventsAnswer,
  Failure,
  HistoryAnswer,
  Submission,
  UnreadAnswer,
  VisitorContext,
} from "./visitor";
import {
  NO_ANSWER,
  readAccepted,
  readAvailability,
  readConversation,
  readEnvelope,
  readEvents,
  readFailure,
  readHistory,
  readUnread,
  refusalDetails,
  seconds,
} from "./visitor";

export type Answer<T> = { ok: true; value: T } | Failure;

/** One send, ready to go out. */
export type OutgoingRequest = Submission & { client_message_id: string; context?: VisitorContext };

export const outgoingRequest = (id: string, submission: Submission, context: VisitorContext): OutgoingRequest => ({
  client_message_id: id,
  ...submission,
  context,
});

export interface VisitorApi {
  start(secret: string, request: OutgoingRequest, proof: string | null): Promise<Answer<AcceptedAnswer>>;
  send(secret: string, request: OutgoingRequest): Promise<Answer<AcceptedAnswer>>;
  conversation(secret: string): Promise<Answer<ConversationAnswer>>;
  /** The latest page, or the one before the cursor `older`. */
  history(secret: string, older?: string): Promise<Answer<HistoryAnswer>>;
  events(secret: string, after: string): Promise<Answer<EventsAnswer>>;
  /** Without a secret: for a new conversation. */
  availability(secret: string | null): Promise<Answer<AvailabilityAnswer>>;
  /** Also keeps the presence of a minimised chat. */
  unread(secret: string): Promise<Answer<UnreadAnswer>>;
  revoke(secret: string): Promise<Answer<true>>;
}

const TIMEOUT_MS = 15_000;

export interface ApiOptions {
  apiBase: string;
  widgetKey: string;
  fetch: typeof fetch;
  clock: Clock;
}

/** Reads the payload of the envelope. null: it is not what was asked for. */
export const payloadOf =
  <T>(read: (payload: unknown) => T | null) =>
  async (response: Response) =>
    read(readEnvelope(await response.json().catch(() => null)));

/** One call of the Visitor API. None ever rejects: a request that got no readable answer resolves to `NO_ANSWER`. */
export const apiCall = ({ apiBase, widgetKey, fetch: request, clock }: ApiOptions) => {
  const base = `${apiBase.replace(/\/+$/, "")}/api/v1/webchat`;
  return async <T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    secret: string | null,
    read: (response: Response) => Promise<T | null>,
    {
      body,
      signal,
      timeoutMs = TIMEOUT_MS,
      keepalive,
    }: { body?: unknown; signal?: AbortSignal; timeoutMs?: number; keepalive?: boolean } = {},
  ): Promise<Answer<T>> => {
    const abort = new AbortController();
    const giveUp = () => abort.abort();
    const stop = clock.after(timeoutMs, giveUp);
    if (signal?.aborted) giveUp();
    signal?.addEventListener("abort", giveUp);
    try {
      const response = await request(base + path, {
        method,
        headers: {
          "X-Widget-Key": widgetKey,
          ...(secret && { Authorization: `Bearer ${secret}` }),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        credentials: "omit",
        cache: "no-store",
        // The address of the page can hold personal data
        referrerPolicy: "strict-origin",
        keepalive,
        signal: abort.signal,
      });
      if (!response.ok) {
        const failure = readFailure(response.status, refusalDetails(await response.json().catch(() => null)));
        return { ...failure, retryAfterMs: failure.retryAfterMs || seconds(response.headers.get("Retry-After")) };
      }
      const value = await read(response);
      // A success that is none, such as the login page of a hotel network: nothing is known, so ask again
      return value === null ? NO_ANSWER : { ok: true, value };
    } catch {
      return NO_ANSWER;
    } finally {
      stop();
      signal?.removeEventListener("abort", giveUp);
    }
  };
};

export const visitorApi = (options: ApiOptions): VisitorApi => {
  const ask = apiCall(options);
  const call = <T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    secret: string | null,
    read: (payload: unknown) => T | null,
    body?: unknown,
  ) => ask(method, path, secret, payloadOf(read), { body });

  const query = (name: string, cursor: string) => `?${name}=${encodeURIComponent(cursor)}`;

  return {
    start: (secret, message, proof) =>
      call("POST", "/conversations", secret, readAccepted, {
        ...message,
        ...(proof ? { verification: { provider: "turnstile", token: proof } } : {}),
      }),
    send: (secret, message) => call("POST", "/messages", secret, readAccepted, message),
    conversation: (secret) => call("GET", "/conversation", secret, readConversation),
    history: (secret, older) => call("GET", `/messages${older ? query("before", older) : ""}`, secret, readHistory),
    events: (secret, after) => call("GET", `/events${query("after", after)}`, secret, readEvents),
    availability: (secret) =>
      call("GET", "/availability", secret, (payload) => (payload ? readAvailability(payload) : null)),
    unread: (secret) => call("GET", "/unread", secret, readUnread),
    revoke: (secret) => call("DELETE", "/conversation", secret, (payload) => (payload ? (true as const) : null)),
  };
};
