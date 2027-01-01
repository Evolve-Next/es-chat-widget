/** What conversation.spec.ts runs in the page: the engine, and nothing on the screen. */
import type { Conversation } from "../../src/webchat/conversation";
import { createConversation } from "../../src/webchat/conversation";
import { browserPorts } from "../../src/webchat/conversation/browser";

declare global {
  interface Window {
    chat: Conversation;
  }
}

const options = { apiBase: "https://api.easysocial.in", widgetKey: "wc_7kP9mX2q" };
window.chat = createConversation({ ...options, ports: browserPorts(options) });
