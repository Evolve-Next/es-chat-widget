/**
 * Settings and the response envelope of the Web chat API. This folder is the ONLY place that knows the wire format:
 * paths, headers and field names. It follows the pinned contract in `contract/webchat/v1/`.
 */
import type { LauncherSettings, WebChatSettings } from "../settings";
import { DEFAULT_LAUNCHER, DEFAULT_SETTINGS } from "../settings";
import { safeLink } from "./links";
import type { WireSettings } from "./wire-settings";

export type { WireSettings };

/** The longest message, in Unicode code points: `text` in `limits.json`. */
export const TEXT_LIMIT = 4096;

/** What an API response means to the caller, without its status codes or envelope. */
export type WireResult =
  { ok: true; payload: unknown } | { ok: false; retryable: boolean; retryAfterMs: number; reason: string };

/** The two requests that say nothing about a Visitor. */
export const publicRequest = (apiBase: string, widgetKey: string, path: "settings" | "availability") => ({
  url: `${apiBase.replace(/\/+$/, "")}/api/v1/webchat/${path}`,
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
const httpsUrl = (value: unknown) => safeLink(text(value), ["https:"]);

/** Whether these settings have a "Continue on WhatsApp" link. */
export const hasWhatsappLink = ({ whatsapp }: WireSettings) => Boolean(whatsapp?.enabled && whatsapp.url);

/** Whether this answer of GET /availability, without a secret, says that no new conversation can start. */
export const isClosed = (payload: unknown) => (payload as { can_start?: unknown }).can_start === false;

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
