import type { Envelope, Settings } from "./contract";

export class WebchatError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly payload: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/** Loader and lazy app are distinct bundles: error identity is a wire shape, not a JS prototype. */
export const isWebchatError = (value: unknown): value is WebchatError =>
  !!value &&
  typeof value === "object" &&
  typeof (value as WebchatError).status === "number" &&
  typeof (value as WebchatError).code === "string" &&
  !!(value as WebchatError).payload &&
  typeof (value as WebchatError).payload === "object";

export class WebchatApi {
  readonly base: string;
  updateRequired = false;
  private updateListeners = new Set<() => void>();
  onUpdateRequired(listener: () => void): () => void {
    this.updateListeners.add(listener);
    if (this.updateRequired) listener();
    return () => this.updateListeners.delete(listener);
  }
  requireUpdate() {
    if (this.updateRequired) return;
    this.updateRequired = true;
    for (const listener of this.updateListeners) listener();
  }
  constructor(
    base: string,
    readonly key: string,
    private readonly request: typeof fetch = (...args) => fetch(...args),
  ) {
    this.base = base.replace(/\/+$/, "") + "/api/v1/webchat";
  }

  async json<T>(path: string, method = "GET", secret?: string, body?: unknown): Promise<T> {
    if (this.updateRequired) throw new WebchatError(426, "WIDGET_UPDATE_REQUIRED");
    const headers = new Headers({ "X-Widget-Key": this.key });
    if (secret) headers.set("Authorization", "Bearer " + secret);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await this.request(this.base + path, {
        method,
        headers,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new WebchatError(503, "SERVICE_UNAVAILABLE");
    }
    const envelope = (await response.json().catch(() => null)) as Envelope<T> | null;
    if (!response.ok || envelope?.success !== true) {
      const payload = (envelope?.payload ?? {}) as Record<string, unknown>;
      if (payload.code === "WIDGET_UPDATE_REQUIRED") this.requireUpdate();
      throw new WebchatError(
        response.status,
        typeof payload.code === "string" ? payload.code : "SERVICE_UNAVAILABLE",
        payload,
      );
    }
    return envelope.payload;
  }

  async file(id: string, secret: string): Promise<Blob> {
    if (this.updateRequired) throw new WebchatError(426, "WIDGET_UPDATE_REQUIRED");
    const response = await this.request(this.base + "/files/" + encodeURIComponent(id), {
      headers: { "X-Widget-Key": this.key, Authorization: "Bearer " + secret },
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      const envelope = (await response.json().catch(() => null)) as Envelope<Record<string, unknown>> | null;
      const payload = envelope?.payload ?? {};
      const code = typeof payload.code === "string" ? payload.code : "FILE_NOT_FOUND";
      if (code === "WIDGET_UPDATE_REQUIRED") this.requireUpdate();
      throw new WebchatError(response.status, code, payload);
    }
    return response.blob();
  }
  settings(): Promise<Settings> {
    return this.json("/settings");
  }
}

export const loadSettings = async (
  api: WebchatApi,
  wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<Settings> => {
  for (const delay of [0, 1000, 2000]) {
    if (delay) await wait(delay);
    try {
      return await api.settings();
    } catch (error) {
      if (!isWebchatError(error) || error.status < 500) throw error;
    }
  }
  throw new WebchatError(503, "SERVICE_UNAVAILABLE");
};
