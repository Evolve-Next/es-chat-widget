/** HTTP calls of the Visitor API for files: uploads, and what the conversation holds. */
import { seconds } from "./visitor";
import type { Answer, ApiOptions } from "./visitor-api";
import { apiCall, payloadOf } from "./visitor-api";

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

export const filesApi = (options: ApiOptions): FilesApi => {
  const call = apiCall(options);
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
