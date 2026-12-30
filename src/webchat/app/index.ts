/** Web chat app: built to webchat/v1/app.js, an ES module that the loader imports when the Visitor opens the chat. */
import type { WebChatApp } from "../app-interface";
import { readSettings } from "../contract";
import { mountPanel } from "./panel";

export const mountV1: WebChatApp["mountV1"] = (frame) => {
  const settings = readSettings(frame.settings);
  if (!settings) throw new Error("Web chat is not enabled");
  // Sending arrives with ticket W2 (easysocial-api#2857). Until then every message is refused, and the chat says so.
  return mountPanel(frame, settings, { sendText: async () => "refused" });
};
