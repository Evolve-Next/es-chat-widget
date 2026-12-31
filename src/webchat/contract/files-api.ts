/** HTTP calls of the Visitor API for files: uploads, and what the conversation holds. */
import type { Clock } from "../conversation/ports";
import { NO_ANSWER, readEnvelope, readFailure, refusalDetails, seconds } from "./visitor";
import type { Answer } from "./visitor-api";

export interface UploadRequest {
  /** One per file that the Visitor sends. The API reserves once for it, however often it is asked. */
  clientUploadId: string;
  name: string;
  type: string;
  size: number;
}

/** The permission to write one object into the storage. */
export interface Grant {
  uploadId: string;
  url: string;
  /** Exactly what the storage gets, and nothing else. */
  headers: Record<string, string>;
  lifetimeMs: number;
}

export interface UploadProgress {
  /** `pending`: no file arrived. A state that this version does not know counts as `processing`. */
  state: "pending" | "processing" | "ready" | "rejected" | "failed" | "cancelled" | "expired";
  /** For POST /messages. Set when `ready`, and only then. */
  mediaId: string | null;
  /** Why it was `rejected` or `failed`. */
  reason: string | null;
}

export interface FilesApi {
  reserve(secret: string, upload: UploadRequest): Promise<Answer<Grant>>;
  complete(secret: string, uploadId: string): Promise<Answer<UploadProgress>>;
  progress(secret: string, uploadId: string): Promise<Answer<UploadProgress>>;
  /** @param outlivesPage sent on even when the page goes away now */
  cancel(secret: string, uploadId: string, outlivesPage?: boolean): Promise<Answer<UploadProgress>>;
  /** The content, with the type that the API names. `signal` gives up. */
  file(secret: string, fileId: string, signal: AbortSignal): Promise<Answer<Blob>>;
}

const TIMEOUT_MS = 15_000;
/** 16 MB at 0.5 Mbit/s take four and a half minutes. */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

const STATES = ["pending", "processing", "ready", "rejected", "failed", "cancelled", "expired"] as const;

type Fields = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** An API in development may take files itself, over http. No other address without encryption gets one. */
const isSafe = (url: string, apiBase: string) =>
  url.startsWith("https://") || (url.startsWith("http://") && new URL(url).origin === new URL(apiBase).origin);

const readGrant = (payload: unknown, apiBase: string): Grant | null => {
  const { upload_id, upload_url, method, required_headers, expires_in } = (payload ?? {}) as Fields;
  const uploadId = text(upload_id);
  const url = text(upload_url);
  if (!uploadId || !url || !isSafe(url, apiBase) || method !== "PUT") return null;
  const headers = Object.entries((required_headers ?? {}) as Fields).filter(
    (header): header is [string, string] => typeof header[1] === "string",
  );
  return { uploadId, url, headers: Object.fromEntries(headers), lifetimeMs: seconds(expires_in) };
};

const readProgress = (payload: unknown): UploadProgress | null => {
  const { state: value, media_id, reason } = (payload ?? {}) as Fields;
  if (!text(value)) return null;
  const state = STATES.find((known) => known === value) ?? "processing";
  const mediaId = state === "ready" ? text(media_id) : null;
  return state === "ready" && !mediaId ? null : { state, mediaId, reason: text(reason) };
};

/** No call ever rejects: a request that got no readable answer resolves to `NO_ANSWER`. */
export const filesApi = (options: {
  apiBase: string;
  widgetKey: string;
  fetch: typeof fetch;
  clock: Clock;
}): FilesApi => {
  const { fetch: request, clock } = options;
  const base = `${options.apiBase.replace(/\/+$/, "")}/api/v1/webchat`;

  const call = async <T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    secret: string,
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
          "X-Widget-Key": options.widgetKey,
          Authorization: `Bearer ${secret}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "strict-origin",
        keepalive,
        signal: abort.signal,
      });
      if (!response.ok) {
        const failure = readFailure(response.status, refusalDetails(await response.json().catch(() => null)));
        return { ...failure, retryAfterMs: failure.retryAfterMs || seconds(response.headers.get("Retry-After")) };
      }
      const value = await read(response);
      return value === null ? NO_ANSWER : { ok: true, value };
    } catch {
      return NO_ANSWER;
    } finally {
      stop();
      signal?.removeEventListener("abort", giveUp);
    }
  };

  const payloadOf =
    <T>(read: (payload: unknown) => T | null) =>
    async (response: Response) =>
      read(readEnvelope(await response.json().catch(() => null)));
  const upload = (id: string) => `/uploads/${encodeURIComponent(id)}`;

  return {
    reserve: (secret, { clientUploadId, name, type, size }) =>
      call(
        "POST",
        "/uploads",
        secret,
        payloadOf((payload) => readGrant(payload, options.apiBase)),
        {
          body: { client_upload_id: clientUploadId, filename: name, content_type: type, size },
        },
      ),
    complete: (secret, id) => call("POST", `${upload(id)}/complete`, secret, payloadOf(readProgress)),
    progress: (secret, id) => call("GET", upload(id), secret, payloadOf(readProgress)),
    cancel: (secret, id, keepalive) => call("DELETE", upload(id), secret, payloadOf(readProgress), { keepalive }),
    file: (secret, id, signal) =>
      call(
        "GET",
        `/files/${encodeURIComponent(id)}`,
        secret,
        async (response) => {
          const content = await response.blob();
          return content.slice(0, content.size, response.headers.get("Content-Type") ?? "");
        },
        { signal, timeoutMs: DOWNLOAD_TIMEOUT_MS },
      ),
  };
};
