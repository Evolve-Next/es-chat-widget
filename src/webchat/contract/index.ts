/**
 * Settings and the response envelope of the Web chat API. This folder is the ONLY place that knows the wire format:
 * paths, headers and field names. It follows the pinned contract in `contract/webchat/v1/`.
 */
import type { LauncherSettings, WebChatSettings } from "../settings";
import { DEFAULT_LAUNCHER, DEFAULT_SETTINGS } from "../settings";

/**
 * `payload` of `VisitorSettingsResponse`. The contract requires most fields. All are optional here, so that a wrong
 * answer costs one field and not the chat.
 */
export interface WireSettings {
  /** Read by `readScope` in `visitor.ts`. */
  scope?: string;
  enabled?: boolean;
  appearance?: {
    name?: string | null;
    avatar_url?: string | null;
    primary_color?: string | null;
    color_scheme?: string | null;
    position?: string | null;
    /** Null or absent: the widget's default. Same for the next one. */
    visitor_bubble_color?: string | null;
    business_bubble_color?: string | null;
  } | null;
  welcome?: { message?: string | null; starters?: string[] | null } | null;
  features?: { file_uploads?: boolean; voice_notes?: boolean; location?: boolean } | null;
  whatsapp?: { enabled?: boolean; url?: string | null } | null;
  branding?: { name?: string | null } | null;
  privacy_url?: string | null;
  unavailable_message?: string | null;
}

/** The longest message, in Unicode code points: `text` in `limits.json`. */
export const TEXT_LIMIT = 4096;

/** What an API response means to the caller, without its status codes or envelope. */
export type WireResult =
  { ok: true; payload: unknown } | { ok: false; retryable: boolean; retryAfterMs: number; reason: string };

export const settingsRequest = (apiBase: string, widgetKey: string) => ({
  url: `${apiBase.replace(/\/+$/, "")}/api/v1/webchat/settings`,
  headers: { "X-Widget-Key": widgetKey },
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads the EasySocial JSON envelope. `body` is the parsed JSON, or null when it was not JSON. */
export const readResponse = (status: number, body: unknown): WireResult => {
  const envelope = isObject(body) ? body : {};
  const payload = envelope.payload;
  if (status >= 200 && status < 300) {
    if (envelope.success === true && isObject(payload)) return { ok: true, payload };
    return { ok: false, retryable: false, retryAfterMs: 0, reason: "unreadable response" };
  }
  const details = isObject(payload) ? payload : {};
  const seconds = Number(details.retry_after);
  return {
    ok: false,
    retryable: status >= 500 || status === 429 || status === 408,
    retryAfterMs: seconds > 0 && Number.isFinite(seconds) ? seconds * 1000 : 0,
    reason: typeof details.code === "string" ? `${status} ${details.code}` : String(status),
  };
};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** `value` if it is an absolute https: URL, else null: nothing else ever becomes a link or an image. */
const httpsUrl = (value: unknown): string | null => {
  try {
    const url = new URL(text(value));
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

/**
 * What the loader shows. It does not read the rest, which every page view would have to load the code for.
 *
 * @returns null when Web chat must stay hidden: not enabled, or not settings at all
 */
export const readLauncher = (payload: unknown): LauncherSettings | null => {
  if (!isObject(payload) || payload.enabled !== true) return null;
  const { appearance } = payload as WireSettings;
  return {
    name: text(appearance?.name) || DEFAULT_LAUNCHER.name,
    primaryColor: text(appearance?.primary_color) || DEFAULT_LAUNCHER.primaryColor,
    side: appearance?.position === "left" ? "left" : "right",
  };
};

/**
 * Turns the wire settings into what the chat shows. Tolerates missing, null and unknown fields. Cuts no text: the API
 * keeps the lengths of `limits.json`, which count characters and not the UTF-16 units of a JavaScript string.
 *
 * @returns null when Web chat must stay hidden, as for the loader
 */
export const readSettings = (payload: unknown): WebChatSettings | null => {
  const launcher = readLauncher(payload);
  if (!launcher) return null;
  const wire = payload as WireSettings;
  const scheme = wire.appearance?.color_scheme;
  const starters = Array.isArray(wire.welcome?.starters) ? wire.welcome.starters : [];
  return {
    ...launcher,
    colorScheme: scheme === "light" || scheme === "dark" ? scheme : "auto",
    avatarUrl: httpsUrl(wire.appearance?.avatar_url),
    visitorBubbleColor: text(wire.appearance?.visitor_bubble_color) || launcher.primaryColor,
    businessBubbleColor: text(wire.appearance?.business_bubble_color) || null,
    welcomeMessage: text(wire.welcome?.message) || DEFAULT_SETTINGS.welcomeMessage,
    starters: starters.map(text).filter(Boolean).slice(0, 4),
    whatsappUrl: wire.whatsapp?.enabled === true ? httpsUrl(wire.whatsapp.url) : null,
    brandName: text(wire.branding?.name) || null,
    privacyUrl: httpsUrl(wire.privacy_url),
    unavailableMessage: text(wire.unavailable_message) || DEFAULT_SETTINGS.unavailableMessage,
  };
};
