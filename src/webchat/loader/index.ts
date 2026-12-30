/**
 * Web chat loader: built to webchat/v1/chat.js.
 *
 * Embed: `<script src="https://cdn.easysocial.in/webchat/v1/chat.js" data-widget-key="wc_…" async></script>`
 */
import type { WebChatApp } from "../app-interface";
import { findLoaderScript, readEmbed } from "./embed";
import { httpSettingsSource } from "./settings-source";
import { startWebChat } from "./start";

declare global {
  interface Window {
    /** Present once Web chat has started; guards against double embeds. */
    ESWebChat?: { version: string };
  }
}

// Nothing here may ever break the page that embeds it, so no error leaves this file
try {
  if (!window.ESWebChat) {
    const script = findLoaderScript();
    const embed = script && readEmbed(script, __WEBCHAT_APP_VERSION__);
    if (!embed) {
      console.info("[Web chat] Hidden: the script tag has no data-widget-key.");
    } else {
      // Only now: a tag without a key must not stop a later one that has it
      window.ESWebChat = { version: __ES_CHAT_VERSION__ };
      const apiBase = embed.apiBase ?? import.meta.env.VITE_API_BASE;
      startWebChat({
        widgetKey: embed.widgetKey,
        apiBase,
        source: httpSettingsSource(apiBase),
        // Browsers may remember a failed module address, so each new attempt asks for a new one
        loadApp: (attempt) =>
          import(/* @vite-ignore */ embed.appUrl + (attempt ? `&retry=${attempt}` : "")) as Promise<WebChatApp>,
      }).catch(() => console.info("[Web chat] Hidden: could not start on this page."));
    }
  }
} catch {
  console.info("[Web chat] Hidden: could not start on this page.");
}
