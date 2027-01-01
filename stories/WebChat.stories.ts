import type { Meta, StoryObj } from "@storybook/html-vite";

import { mountPanel } from "../src/webchat/app/panel";
import { createSound } from "../src/webchat/app/sound";
import styles from "../src/webchat/app/styles.scss?inline";
import { readSettings } from "../src/webchat/contract";
import type { WireFixtureName } from "../src/webchat/contract/fixtures";
import { wireFixtureNames, wireFixtures } from "../src/webchat/contract/fixtures";
import type { ConversationState } from "../src/webchat/conversation";
import type { Media, Option, Question } from "../src/webchat/conversation/message";
import { sampleConversation, sampleItem } from "../src/webchat/dev/sample-conversation";
import { ALL_FEATURES, sampleMedia, sampleUpload } from "../src/webchat/dev/sample-media";
import { fixtureSettingsSource, SettingsError } from "../src/webchat/loader/settings-source";
import { startWebChat } from "../src/webchat/loader/start";
import type { FileView, VoiceState } from "../src/webchat/media";

interface WebChatArgs {
  settings: WireFixtureName;
  state: "closed" | "open" | "menu" | "app fails to load";
  /** What the conversation holds, and what goes on with it. */
  conversation: Partial<ConversationState>;
  /** What is on its way, or in the recorder. */
  media: Parameters<typeof sampleMedia>[1];
  direction: "ltr" | "rtl";
  /** Dark host page so auto colour scheme opens in dark mode. */
  dark: boolean;
}

const drawing = (hue: number, sign: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><rect width="640" height="480" fill="hsl(${hue} 60% 70%)"/><circle cx="320" cy="240" r="140" fill="hsl(${hue} 60% 40%)"/><text x="320" y="270" font-size="90" text-anchor="middle" fill="#fff">${sign}</text></svg>`,
  )}`;
/** What the files of the stories show, by their ID. */
const sampleFiles = (): Record<string, FileView> => ({
  small: { state: "ready", url: drawing(200, "Photo"), inline: "image", size: 20_480 },
  photo: { state: "ready", url: drawing(200, "Photo"), inline: "image", size: 184_320 },
  poster: { state: "ready", url: drawing(20, "Video"), inline: "image", size: 20_480 },
  broken: { state: "failed" },
});

/** Starts Web chat as on a customer's page, then brings it to the wanted state the way a Visitor would. */
const start = async ({ settings, state, conversation, media }: WebChatArgs) => {
  const host = await startWebChat({
    widgetKey: settings,
    apiBase: "https://api.example.com",
    source: fixtureSettingsSource(wireFixtures),
    loadApp: async () => {
      if (state === "app fails to load") throw new SettingsError("offline", true);
      return {
        mountV1(frame) {
          frame.addStyles(styles);
          return mountPanel(frame, readSettings(frame.settings)!, sampleConversation(conversation), createSound(), {
            media: sampleMedia(sampleFiles(), media),
            features: ALL_FEATURES,
          });
        },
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
    document.body.style.background = args.dark ? "#16181a" : "#ffffff";
    document.body.style.color = args.dark ? "#f3f4f6" : "#111827";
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
    media: { control: "object" },
    direction: { control: "inline-radio", options: ["ltr", "rtl"], description: "Direction of the page" },
    dark: { control: "boolean", description: "Dark website background (triggers dark chat in auto mode)" },
  },
  args: { settings: "default", state: "open", conversation: {}, media: {}, direction: "ltr", dark: false },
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
const words = { header: null, body: "", footer: null };
const file = (id: string, more: Partial<Media> = {}): Media => ({
  ...media,
  id,
  filename: null,
  caption: null,
  ...more,
});
const ask = (body: string, question: Question, selectedOptionId: string | null = null) =>
  sampleItem("business", {
    type: "prompt",
    question,
    state: selectedOptionId ? "answered" : "open",
    selectedOptionId,
    ...words,
    body,
  });
/** A chat in which the Visitor may do everything. */
const able = { canStart: true, canSend: true, canUpload: true, canReact: true, canSubmitCsat: true };
const types = (...items: ConversationState["items"]) => chat({ items, capabilities: able });

export const Photos: Story = types(
  sampleItem("business", {
    type: "image",
    media: file("photo", {
      previewId: "small",
      filename: "front.jpg",
      width: 1280,
      height: 960,
      caption: "*Front* view",
    }),
  }),
  sampleItem("visitor", { type: "image", media: file("photo", { previewId: "small", width: 600, height: 900 }) }),
  sampleItem("business", { type: "image", media: file("slow", { previewId: "pending", caption: "Still loading" }) }),
  sampleItem("business", { type: "image", media: file("broken") }),
  sampleItem("business", { type: "image", media: file("gone", { available: false, caption: "Removed" }) }),
);
export const VideoAndSound: Story = {
  ...types(
    sampleItem("business", {
      type: "video",
      media: file("video", { previewId: "poster", durationSeconds: 32.5, width: 1280, height: 720, caption: "Demo" }),
    }),
    sampleItem("business", { type: "audio", media: file("song", { filename: "jingle.mp3", durationSeconds: 61 }) }),
    sampleItem("visitor", { type: "audio", media: file("voice", { voice: true, durationSeconds: 7.2 }) }),
  ),
  name: "Video, audio and voice notes",
};
export const Documents: Story = types(
  sampleItem("business", {
    type: "document",
    media: file("brief", {
      filename: "brief.pdf",
      mimeType: "application/pdf",
      size: 245_760,
      caption: "Project brief",
    }),
  }),
  sampleItem("visitor", {
    type: "document",
    media: file("sheet", {
      filename: "a-very-long-name-that-does-not-fit-on-one-line-of-the-chat.xlsx",
      size: 4_245_760,
    }),
  }),
);
export const Locations: Story = types(
  sampleItem("business", {
    type: "location",
    latitude: 28.6129,
    longitude: 77.2295,
    name: "India Gate",
    address: "New Delhi",
  }),
  sampleItem("visitor", { type: "location", latitude: 28.6, longitude: 77.2, name: null, address: null }),
);
const departments: Question = {
  kind: "list",
  button: "Departments",
  sections: [
    { title: "Before you buy", options: [{ id: "sales", title: "Sales", description: "Plans and pricing" }] },
    { title: "After you bought", options: options("Support", "Returns") },
  ],
};
const dates: Question = {
  kind: "date_picker",
  timeZone: "Asia/Kolkata",
  dates: [
    { id: "a", title: "Thursday - 7 Jan 2027", date: "2027-01-07" },
    { id: "b", title: "Friday - 8 Jan 2027", date: "2027-01-08" },
    { id: "c", title: "Monday - 1 Feb 2027", date: "2027-02-01" },
  ],
};
export const Choices: Story = types(
  ask("Choose a plan", { kind: "button", options: options("Pro", "Basic", "Talk to a person") }),
  ask("Which department?", departments),
  ask("When may we call you?", dates),
  ask("How was your experience?", { kind: "csat", options: options("Bad", "Poor", "Fair", "Good", "Excellent") }),
);
export const ChoicesMade: Story = types(
  ask("Choose a plan", { kind: "button", options: options("Pro", "Basic") }, "Pro"),
  sampleItem("visitor", { type: "reply", kind: "button_reply", optionId: "Pro", title: "Pro" }),
  ask("Which department?", departments, "sales"),
  ask("When may we call you?", dates, "2027-01-08"),
  ask("How was your experience?", { kind: "csat", options: options("Poor", "Good", "Excellent") }, "Good"),
);
export const LinksAndUnknown: Story = {
  ...types(
    sampleItem("business", {
      type: "link",
      label: "View plans",
      url: "https://example.com/plans",
      header: null,
      body: "Explore plans",
      footer: "Prices without tax",
    }),
    sampleItem("business", { type: "unknown" }),
  ),
  name: "A link button, and an unknown type",
};
export const PhoneChoices: Story = { ...Choices, globals: phone };
export const RightToLeftFiles: Story = {
  args: { ...Documents.args, settings: "arabic", direction: "rtl" },
};
export const Uploads: Story = {
  args: {
    ...chat({ capabilities: able }).args,
    media: {
      uploads: {
        items: [
          sampleUpload({ state: "uploading", progress: 0.4, caption: "Project brief" }),
          sampleUpload({ name: "photo.jpg", kind: "image", state: "checking", progress: 1 }),
          sampleUpload({ name: "clip.mp4", kind: "video" }),
          sampleUpload({ name: "plan.docx", state: "failed", failure: "NETWORK", canRetry: true }),
          sampleUpload({ name: "secret.pdf", state: "failed", failure: "FILE_ENCRYPTED" }),
        ],
        unsent: 2,
      },
    },
  },
};
const recorder = (voice: VoiceState): Story => ({
  args: { ...chat({ capabilities: able }).args, media: { voice } },
});
export const Recording: Story = recorder({ phase: "recording", startedAt: Date.now(), endsAt: Date.now() + 300_000 });
export const RecordingToSend: Story = recorder({
  phase: "preview",
  url: "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
  durationMs: 7200,
  stoppedBy: "visitor",
});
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

// New Page states and dark mode variants

const inDark = (story: Story): Story => ({ ...story, args: { ...story.args, dark: true } });

export const TeamMember: Story = {
  ...chat({
    items: [
      sampleItem("visitor", "Do you make custom brass shades?"),
      sampleItem("business", "Yes, we turn them to order in our workshop.", { senderName: "Maya" }),
      sampleItem("business", "Lead time is about five business days.", { senderName: "Maya" }),
    ],
  }),
  name: "Team member first name",
};
export const QuietTimeLines: Story = {
  ...chat({
    items: [
      sampleItem("visitor", "Can I change the shade colour?", {
        createdAt: new Date(Date.now() - 86_400_000 - 7_200_000).toISOString(),
      }),
      sampleItem("business", "Sure, we have cream linen and brushed brass.", {
        createdAt: new Date(Date.now() - 86_400_000).toISOString(),
        senderName: "Maya",
      }),
      sampleItem("visitor", "Brushed brass please!"),
    ],
  }),
  name: "Quiet time lines across days and hours",
};

export const DarkOpen: Story = inDark(Open);
export const DarkClosed: Story = inDark(Closed);
export const DarkMenu: Story = inDark(Menu);
export const DarkUnavailable: Story = inDark(Unavailable);
export const DarkRightToLeft: Story = inDark(RightToLeft);
export const DarkConversation: Story = inDark(Conversation);
export const DarkTyping: Story = inDark(Typing);
export const DarkTeamMember: Story = inDark(TeamMember);
export const DarkQuietTimeLines: Story = inDark(QuietTimeLines);
export const DarkNotSent: Story = inDark(NotSent);
export const DarkPhotos: Story = inDark(Photos);
export const DarkVideoAndSound: Story = inDark(VideoAndSound);
export const DarkDocuments: Story = inDark(Documents);
export const DarkLocations: Story = inDark(Locations);
export const DarkChoices: Story = inDark(Choices);
export const DarkChoicesMade: Story = inDark(ChoicesMade);
export const DarkUploads: Story = inDark(Uploads);
export const DarkRecording: Story = inDark(Recording);
export const DarkRecordingToSend: Story = inDark(RecordingToSend);
export const DarkOffline: Story = inDark(Offline);
export const DarkReconnecting: Story = inDark(Reconnecting);
export const DarkRateLimit: Story = inDark(RateLimit);
export const DarkVerifying: Story = inDark(Verifying);
export const DarkExpired: Story = inDark(Expired);
export const DarkRevoked: Story = inDark(Revoked);
export const DarkOutdated: Story = inDark(Outdated);
export const DarkPhone: Story = inDark(Phone);
export const DarkPhoneConversation: Story = inDark(PhoneConversation);
export const DarkPhoneChoices: Story = inDark(PhoneChoices);
