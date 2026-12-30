import type { Meta, StoryObj } from "@storybook/html-vite";

import { mountPanel } from "../src/webchat/app/panel";
import { createSound } from "../src/webchat/app/sound";
import { readSettings } from "../src/webchat/contract";
import type { WireFixtureName } from "../src/webchat/contract/fixtures";
import { wireFixtureNames, wireFixtures } from "../src/webchat/contract/fixtures";
import type { ConversationState } from "../src/webchat/conversation";
import type { Option } from "../src/webchat/conversation/message";
import { sampleConversation, sampleItem } from "../src/webchat/dev/sample-conversation";
import { fixtureSettingsSource, SettingsError } from "../src/webchat/loader/settings-source";
import { startWebChat } from "../src/webchat/loader/start";

interface WebChatArgs {
  settings: WireFixtureName;
  state: "closed" | "open" | "menu" | "app fails to load";
  /** What the conversation holds, and what goes on with it. */
  conversation: Partial<ConversationState>;
  direction: "ltr" | "rtl";
}

/** Starts Web chat as on a customer's page, then brings it to the wanted state the way a Visitor would. */
const start = async ({ settings, state, conversation }: WebChatArgs) => {
  const host = await startWebChat({
    widgetKey: settings,
    apiBase: "https://api.example.com",
    source: fixtureSettingsSource(wireFixtures),
    loadApp: async () => {
      if (state === "app fails to load") throw new SettingsError("offline", true);
      return {
        mountV1: (frame) =>
          mountPanel(frame, readSettings(frame.settings)!, sampleConversation(conversation), createSound()),
      };
    },
  });
  const click = (selector: string) => host?.shadowRoot?.querySelector<HTMLElement>(selector)?.click();
  if (state === "closed") {
    // Unread messages are there before the chat is opened, once the app is
    if (conversation.unreadCount) {
      click(".launcher");
      await new Promise((resolve) => setTimeout(resolve, 50));
      click(".icon-button[aria-label='Close chat']");
    }
    return;
  }
  click(".launcher");
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (state === "menu") click(".menu-anchor button");
};

const meta = {
  title: "Web chat",
  tags: ["autodocs"],
  // One chat per page, fixed to the window: each story gets a frame of its own in the docs
  parameters: { docs: { story: { inline: false, iframeHeight: 720 } } },
  render: (args) => {
    document.querySelector("es-webchat")?.remove();
    document.documentElement.dir = args.direction;
    void start(args);
    const page = document.createElement("main");
    page.style.cssText = "padding:32px;font:16px/1.6 system-ui;max-width:560px";
    page.textContent = "The customer's page.";
    return page;
  },
  argTypes: {
    settings: { control: "select", options: wireFixtureNames },
    state: { control: "inline-radio", options: ["closed", "open", "menu", "app fails to load"] },
    conversation: { control: "object" },
    direction: { control: "inline-radio", options: ["ltr", "rtl"], description: "Direction of the page" },
  },
  args: { settings: "default", state: "open", conversation: {}, direction: "ltr" },
} satisfies Meta<WebChatArgs>;

export default meta;
type Story = StoryObj<WebChatArgs>;

const phone = { viewport: { value: "mobile2", isRotated: false } };

export const Open: Story = {};
export const Closed: Story = { args: { state: "closed" } };
export const Menu: Story = { args: { state: "menu" } };
export const Unavailable: Story = { args: { conversation: { isAvailable: false } } };
export const AppFailsToLoad: Story = { args: { state: "app fails to load" } };
export const Left: Story = { args: { settings: "full" } };
export const RightToLeft: Story = { args: { settings: "arabic", direction: "rtl" } };
export const Minimal: Story = { name: "No starters, links or WhatsApp", args: { settings: "minimal" } };
export const Formatted: Story = { name: "Formatted welcome", args: { settings: "formatted" } };
export const LightColour: Story = { name: "Light brand colour", args: { settings: "light-colour" } };
export const WhiteLabel: Story = { name: "White-label brand", args: { settings: "white_label" } };
export const NoBrand: Story = {
  name: "White-label without a brand name",
  args: { settings: "white_label_without_brand" },
};
export const HtmlInText: Story = { name: "HTML in text (shown as text)", args: { settings: "html-in-text" } };
export const LongText: Story = { args: { settings: "long-text" } };
export const LongestEmoji: Story = {
  name: "Emoji and scripts at the length limit",
  args: { settings: "unicode_at_limit" },
};
export const Phone: Story = { args: { settings: "long-text" }, globals: phone };
export const PhoneUnavailable: Story = { args: { conversation: { isAvailable: false } }, globals: phone };

// Conversations

const options = (...titles: string[]): Option[] => titles.map((title) => ({ id: title, title }));
const media = {
  id: "file",
  mimeType: null,
  size: null,
  available: true,
  voice: false,
  durationSeconds: null,
  width: null,
  height: null,
  previewId: null,
};
const talk: ConversationState["items"] = [
  sampleItem("visitor", "Do you ship to Goa?"),
  sampleItem("business", "Yes, in *three to five days*.\nSee https://example.com/shipping 📦", {
    reactions: { visitor: "👍" },
  }),
  sampleItem("visitor", "Great, thanks!", { status: "delivered" }),
];
const chat = (conversation: Partial<ConversationState>): Story => ({
  args: { conversation: { phase: "active", items: talk, connection: "live", ...conversation } },
});

export const Conversation: Story = chat({});
export const Typing: Story = chat({ businessTyping: true });
export const PhoneConversation: Story = { ...chat({}), globals: phone };
export const Statuses: Story = chat({
  items: (["sending", "sent", "delivered", "read"] as const).map((status) =>
    sampleItem("visitor", `This one is ${status}`, { status }),
  ),
});
export const NotSent: Story = {
  ...chat({
    items: [
      sampleItem("visitor", "No answer from the API", { status: "failed", failure: "NETWORK", canRetry: true }),
      sampleItem("visitor", "Refused for good", { status: "failed", failure: "VALIDATION_FAILED" }),
      sampleItem("visitor", "Not verified", { status: "failed", failure: "VERIFICATION_FAILED", canRetry: true }),
    ],
  }),
  name: "Messages that were not sent",
};
export const OtherTypes: Story = {
  ...chat({
    items: [
      sampleItem("business", {
        type: "prompt",
        question: { kind: "button", options: options("Pro", "Basic") },
        state: "open",
        selectedOptionId: null,
        header: null,
        body: "Choose a plan",
        footer: null,
      }),
      sampleItem("visitor", { type: "reply", kind: "button_reply", optionId: "Pro", title: "Pro" }),
      sampleItem("business", {
        type: "link",
        label: "View plans",
        url: "https://example.com/plans",
        header: null,
        body: "Explore plans",
        footer: null,
      }),
      sampleItem("business", {
        type: "document",
        media: { ...media, filename: "brief.pdf", caption: "Project brief" },
      }),
      sampleItem("business", { type: "image", media: { ...media, filename: null, caption: null, available: false } }),
      sampleItem("visitor", {
        type: "location",
        latitude: 28.6129,
        longitude: 77.2295,
        name: "India Gate",
        address: "New Delhi",
      }),
      sampleItem("business", { type: "unknown" }),
    ],
  }),
  name: "Other message types, before W3",
};
export const Unread: Story = {
  args: { state: "closed", conversation: { phase: "active", items: talk, unreadCount: 120 } },
};
export const History: Story = {
  ...chat({
    hasOlder: true,
    items: Array.from({ length: 30 }, (_, index) => sampleItem(index % 3 ? "business" : "visitor", `Message ${index}`)),
  }),
  name: "Older messages to load",
};
export const Loading: Story = chat({ phase: "loading", items: [], connection: "connecting" });
export const Offline: Story = chat({ isOnline: false });
export const Reconnecting: Story = chat({ connection: "reconnecting" });
export const RateLimit: Story = { ...chat({ limitedUntil: Date.now() + 42_000 }), name: "Too many messages" };
export const Verifying: Story = chat({ phase: "welcome", items: [talk[0]!], isVerifying: true });
export const Expired: Story = {
  args: { conversation: { ended: { reason: "expired", drafts: ["Is my order on its way?"] } } },
};
export const Revoked: Story = { args: { conversation: { ended: { reason: "revoked", drafts: [] } } } };
export const EndedBesideChat: Story = {
  ...chat({ ended: { reason: "revoked", drafts: ["Is my order on its way?"] } }),
  name: "Ended, and another tab has started the next chat",
};
export const MemoryOnly: Story = { ...chat({ isMemoryOnly: true }), name: "The browser stores nothing" };
export const IncompleteReset: Story = { args: { conversation: { isResetIncomplete: true } } };
export const Outdated: Story = { ...chat({ phase: "outdated" }), name: "Update required" };
export const OutdatedWithText: Story = {
  args: { conversation: { phase: "outdated", ended: { reason: "expired", drafts: ["Is my order on its way?"] } } },
  name: "Update required, with a text to copy",
};
