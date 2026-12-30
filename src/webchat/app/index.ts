/** Web chat app: built to webchat/v1/app.js, an ES module that the loader imports when the Visitor opens the chat. */
import type { WebChatApp, WebChatFrame } from "../app-interface";
import { readSettings } from "../contract";
import { readFeatures } from "../contract/features";
import { readScope } from "../contract/visitor";
import { createConversation } from "../conversation";
import { browserPorts } from "../conversation/browser";
import { findLoaderScript, readEmbed } from "../loader/embed";
import { createMedia } from "../media";
import { browserMediaPorts } from "../media/browser";
import { mountPanel } from "./panel";
import { createSound } from "./sound";
import styles from "./styles.scss?inline";

/** From the loader, or as the first loader did not hand it over: from the script tag. */
const embedOf = (frame: WebChatFrame): NonNullable<WebChatFrame["embed"]> => {
  if (frame.embed) return frame.embed;
  const script = findLoaderScript();
  const embed = script && readEmbed(script, "");
  if (!embed) throw new Error("Web chat has no widget key");
  return { widgetKey: embed.widgetKey, apiBase: embed.apiBase ?? import.meta.env.VITE_API_BASE };
};

export const mountV1: WebChatApp["mountV1"] = (frame) => {
  const settings = readSettings(frame.settings);
  if (!settings) throw new Error("Web chat is not enabled");
  const embed = embedOf(frame);
  const sound = createSound();
  const ports = browserPorts(embed);
  const conversation = createConversation({
    ...embed,
    scope: readScope(frame.settings),
    ports,
    onAlert: sound.play,
  });
  const features = readFeatures(frame.settings);
  const media = createMedia({ ...embed, chat: conversation, features, ports: browserMediaPorts(ports) });
  // Here and not in the panel: app.js is 1% smaller when its styles do not stand between its code
  frame.addStyles(styles);
  return mountPanel(frame, settings, conversation, sound, { media, features, geolocation: navigator.geolocation });
};
