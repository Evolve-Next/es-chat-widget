import { loadSettings, WebchatApi } from "./api";
import { startWidget } from "./shell";

const doc = document;
const script =
  doc.currentScript instanceof HTMLScriptElement
    ? doc.currentScript
    : doc.querySelector<HTMLScriptElement>('script[src*="/webchat/v1/chat.js"][data-widget-key]');
const key = script?.dataset.widgetKey;
const bootMarker = Symbol.for("easysocial.webchat.v1");
const usePage = doc as unknown as Record<symbol, boolean | undefined>;
if (script && key && !usePage[bootMarker] && !doc.querySelector('[data-easysocial-webchat="v1"]')) {
  usePage[bootMarker] = true;
  const api = new WebchatApi(import.meta.env.VITE_API_BASE, key);
  const panelUrl = new URL("chat-app.js", script.src).href;
  const boot = () =>
    void startWidget({
      document: doc,
      api,
      loadSettings: () => loadSettings(api),
      loadPanel: () => import(/* @vite-ignore */ panelUrl),
    });
  if (doc.body) boot();
  else doc.addEventListener("DOMContentLoaded", boot, { once: true });
}
