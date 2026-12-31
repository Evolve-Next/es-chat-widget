import { readResponse, settingsRequest } from "../contract";

/** Settings could not be loaded. `retryable` says whether trying again can help. */
export class SettingsError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs = 0,
  ) {
    super(message);
    this.name = "SettingsError";
  }
}

/** The seam between the loader and wherever the public settings come from. Resolves to the wire payload. */
export interface SettingsSource {
  load(widgetKey: string): Promise<unknown>;
}

const TIMEOUT_MS = 10_000;

/** Loads settings from the EasySocial API. A request that takes longer than ten seconds counts as failed. */
export const httpSettingsSource = (apiBase: string, fetchImpl: typeof fetch = fetch): SettingsSource => ({
  async load(widgetKey) {
    const { url, headers } = settingsRequest(apiBase, widgetKey);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    let status: number;
    let body: unknown;
    try {
      const response = await fetchImpl(url, {
        headers,
        credentials: "omit",
        // The address of the page can hold personal data
        referrerPolicy: "strict-origin",
        signal: abort.signal,
      });
      status = response.status;
      const raw = await response.text();
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
    } catch {
      throw new SettingsError("network error", true);
    } finally {
      clearTimeout(timer);
    }
    const result = readResponse(status, body);
    if (!result.ok) throw new SettingsError(result.reason, result.retryable, result.retryAfterMs);
    return result.payload;
  },
});

/** Serves settings from memory. An unknown key fails like a key that the API does not know. */
export const fixtureSettingsSource = (fixtures: Record<string, unknown>): SettingsSource => ({
  async load(widgetKey) {
    if (!(widgetKey in fixtures)) throw new SettingsError("403 CHANNEL_DISABLED", false);
    return fixtures[widgetKey];
  },
});

const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16_000];

/** A longer wait is not worth it: the Visitor has left the page, and `setTimeout` turns 25 days into no wait at all. */
const LONGEST_WAIT_MS = 5 * 60_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resolves at once, or when an offline browser is back online. */
const online = () =>
  navigator.onLine === false
    ? new Promise<void>((resolve) => window.addEventListener("online", () => resolve(), { once: true }))
    : Promise.resolve();

/**
 * Loads settings, retrying temporary failures quietly after 1, 2, 4, 8 and 16 seconds (plus up to 25% jitter, and never
 * before the delay the server asked for). Rejects with the last error, also when the server asks for more than five
 * minutes.
 */
export const loadWithRetry = async (
  source: SettingsSource,
  widgetKey: string,
  { wait = pause, random = Math.random }: { wait?: (ms: number) => Promise<void>; random?: () => number } = {},
): Promise<unknown> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await source.load(widgetKey);
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (!(error instanceof SettingsError) || !error.retryable || delay === undefined) throw error;
      if (error.retryAfterMs > LONGEST_WAIT_MS) throw error;
      await wait(Math.max(delay * (1 + random() * 0.25), error.retryAfterMs));
      await online();
    }
  }
};
