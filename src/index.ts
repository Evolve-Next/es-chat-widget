/**
 * CDN entry: built to es.chat.js / es.chat.min.js.
 *
 * Embed: `<script src="https://cdn.easysocial.in/es.chat.min.js?t=WIDGET_TOKEN"></script>`
 */
import { httpConfigSource } from "./core/config";
import { findEmbedScript, installAssets, readEmbedSettings, start } from "./core/embed";
import { mount } from "./core/mount";

declare global {
  interface Window {
    /** Present once the widget script has run; guards against double embeds. */
    ESChat?: { version: string; mount: typeof mount };
  }
}

const boot = () => {
  if (window.ESChat) return;
  window.ESChat = { version: __ES_CHAT_VERSION__, mount };

  const script = findEmbedScript();
  const settings = script && readEmbedSettings(script);
  if (!settings) {
    console.error("A valid token is required");
    console.info('Provide token either in "t" or "token"');
    return;
  }

  installAssets(settings.stylesheetHref);
  void start(settings, httpConfigSource(settings.apiBase ?? import.meta.env.VITE_API_BASE));
};

boot();
