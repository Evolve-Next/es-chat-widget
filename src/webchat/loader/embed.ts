/** Everything the embed code tells the loader. */
export interface EmbedSettings {
  widgetKey: string;
  /** `data-api` override of the API origin built into the script. */
  apiBase: string | null;
  /** `app.js` next to the loader, on whichever CDN host served it. */
  appUrl: string;
}

const LOADER_PATH = /\/webchat\/v1\/chat\.js$/;

const isLoader = (script: HTMLScriptElement) => {
  try {
    return LOADER_PATH.test(new URL(script.src).pathname);
  } catch {
    return false;
  }
};

/**
 * Finds the `<script>` that loaded Web chat. `document.currentScript` covers plain, async and injected scripts; the
 * search covers pages where an optimizer runs scripts in its own way.
 */
export const findLoaderScript = (doc: Document = document): HTMLScriptElement | null => {
  const current = doc.currentScript;
  if (current instanceof HTMLScriptElement && isLoader(current)) return current;
  return [...doc.querySelectorAll<HTMLScriptElement>("script[data-widget-key]")].find(isLoader) ?? null;
};

/** @returns null when the script has no `data-widget-key` */
export const readEmbed = (script: HTMLScriptElement, appVersion: string): EmbedSettings | null => {
  const widgetKey = script.dataset.widgetKey?.trim();
  if (!widgetKey) return null;
  return {
    widgetKey,
    apiBase: script.dataset.api || null,
    appUrl: new URL(`app.js?v=${appVersion}`, script.src).href,
  };
};
