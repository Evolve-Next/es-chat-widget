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

/** Load state of the links this module added, so later callers share it. */
const linkLoads = new WeakMap<HTMLLinkElement, Promise<void>>();

const whenLinkLoads = (link: HTMLLinkElement) =>
  new Promise<void>((resolve, reject) => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener("error", () => reject(new Error(`Stylesheet failed to load: ${link.href}`)), {
      once: true,
    });
  });

/**
 * Adds a stylesheet `<link>` once per href.
 *
 * @returns resolves once the stylesheet has loaded (rejects if it fails), including for a matching link the host
 *   page already had
 */
export const ensureStylesheet = (href: string, doc: Document = document): Promise<void> => {
  const existing = doc.querySelector<HTMLLinkElement>(`link[rel="stylesheet"][href="${CSS.escape(href)}"]`);
  if (existing) return linkLoads.get(existing) ?? (existing.sheet ? Promise.resolve() : whenLinkLoads(existing));

  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  // Listen before inserting: a cached stylesheet can fire `load` straight away.
  const loaded = whenLinkLoads(link);
  linkLoads.set(link, loaded);
  doc.head.append(link);
  return loaded;
};

/**
 * Adds the widget font and stylesheet to the host page.
 *
 * @returns resolves once the widget stylesheet has loaded. The font is not waited for: text renders in the fallback
 *   font and swaps when Roboto arrives, without moving the layout.
 */
export const installAssets = (stylesheetHref: string, doc: Document = document): Promise<void> => {
  ensureStylesheet(FONT_HREF, doc).catch(() => {});
  return ensureStylesheet(stylesheetHref, doc);
};

const whenBodyReady = (doc: Document) =>
  doc.body
    ? Promise.resolve(doc.body)
    : new Promise<HTMLElement>((resolve) =>
        doc.addEventListener("DOMContentLoaded", () => resolve(doc.body), { once: true }),
      );

/**
 * Adds the font and stylesheet, loads config for the embed's token, and mounts the widget on `<body>`.
 *
 * Mounting waits for the stylesheet as well as the config: the widget's DOM without its CSS is a page-long column of
 * unsized icons and text in the host page's flow.
 *
 * @returns the widget handle, or null when the config or the stylesheet could not be loaded (the reason is logged)
 */
export const start = async (
  settings: EmbedSettings,
  source: ConfigSource,
  doc: Document = document,
): Promise<WidgetHandle | null> => {
  try {
    const [config, body] = await Promise.all([
      source.load(settings.token),
      whenBodyReady(doc),
      installAssets(settings.stylesheetHref, doc),
    ]);
    return mount(body, config, { nudge: settings.nudge });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return null;
  }
};
