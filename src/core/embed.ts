import type { ConfigSource } from "./config";
import type { MountOptions, WidgetHandle } from "./mount";
import { mount } from "./mount";

const FONT_HREF = "https://fonts.googleapis.com/css?family=Roboto:400,500,600";

/** Everything the embed snippet tells the widget. */
export interface EmbedSettings {
  token: string;
  /** `data-api` override of the build's API origin. */
  apiBase: string | null;
  /** Stylesheet next to the script: `es.chat.min.js` → `es.chat.min.css`, `es.chat.js` → `es.chat.css`. */
  stylesheetHref: string;
  nudge: MountOptions["nudge"];
}

/**
 * Finds the `<script>` that loaded the widget.
 *
 * `document.currentScript` covers classic, async and dynamically injected scripts (Next.js `lazyOnload`); the
 * selector is the old fallback for anything else.
 */
export const findEmbedScript = (doc: Document = document): HTMLScriptElement | null => {
  const current = doc.currentScript;
  if (current instanceof HTMLScriptElement && /es\.chat/.test(current.src)) return current;
  return doc.querySelector<HTMLScriptElement>('script[src*="es.chat"]');
};

/**
 * Reads the embed snippet: `<script src=".../es.chat.min.js?t=TOKEN" data-api="…" data-nudge="10" data-nudge-text="…">`.
 *
 * @returns null when the script carries no `t` / `token` parameter
 */
export const readEmbedSettings = (script: HTMLScriptElement): EmbedSettings | null => {
  const src = new URL(script.src, script.ownerDocument.baseURI);
  const token = src.searchParams.get("t") ?? src.searchParams.get("token");
  if (!token) return null;

  const stylesheet = new URL(src.href);
  stylesheet.search = "";
  stylesheet.hash = "";
  stylesheet.pathname = stylesheet.pathname.replace(/\.js$/, ".css");

  const nudgeSeconds = script.dataset.nudge;
  const nudge =
    nudgeSeconds !== undefined
      ? {
          delayMs:
            Number.isFinite(Number(nudgeSeconds)) && nudgeSeconds !== "" ? Number(nudgeSeconds) * 1000 : undefined,
          text: script.dataset.nudgeText || undefined,
        }
      : false;

  return {
    token,
    apiBase: script.dataset.api || null,
    stylesheetHref: stylesheet.href,
    nudge,
  };
};

/** Adds a stylesheet `<link>` once per href. */
export const ensureStylesheet = (href: string, doc: Document = document) => {
  if (doc.querySelector(`link[rel="stylesheet"][href="${CSS.escape(href)}"]`)) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  doc.head.append(link);
};

/** Adds the widget font and stylesheet to the host page. */
export const installAssets = (stylesheetHref: string, doc: Document = document) => {
  ensureStylesheet(FONT_HREF, doc);
  ensureStylesheet(stylesheetHref, doc);
};

const whenBodyReady = (doc: Document) =>
  doc.body
    ? Promise.resolve(doc.body)
    : new Promise<HTMLElement>((resolve) =>
        doc.addEventListener("DOMContentLoaded", () => resolve(doc.body), { once: true }),
      );

/**
 * Loads config for the embed's token and mounts the widget on `<body>`.
 *
 * @returns the widget handle, or null when config could not be loaded (the reason is logged, as before)
 */
export const start = async (
  settings: EmbedSettings,
  source: ConfigSource,
  doc: Document = document,
): Promise<WidgetHandle | null> => {
  try {
    const [config, body] = await Promise.all([source.load(settings.token), whenBodyReady(doc)]);
    return mount(body, config, { nudge: settings.nudge });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return null;
  }
};
