import type { Meta, StoryObj } from "@storybook/html-vite";

import type { ChatActions } from "../src/webchat/app/panel";
import { mountPanel } from "../src/webchat/app/panel";
import { readSettings } from "../src/webchat/contract";
import type { WireFixtureName } from "../src/webchat/contract/fixtures";
import { wireFixtureNames, wireFixtures } from "../src/webchat/contract/fixtures";
import { fixtureSettingsSource, SettingsError } from "../src/webchat/loader/settings-source";
import { startWebChat } from "../src/webchat/loader/start";

interface WebChatArgs {
  settings: WireFixtureName;
  state: "closed" | "open" | "menu" | "unavailable" | "app fails to load";
  direction: "ltr" | "rtl";
}

const refuse: ChatActions = { sendText: async () => "refused" };

/** Starts Web chat as on a customer's page, then brings it to the wanted state the way a Visitor would. */
const start = async ({ settings, state }: WebChatArgs) => {
  const host = await startWebChat({
    widgetKey: settings,
    source: fixtureSettingsSource(wireFixtures),
    loadApp: async () => {
      if (state === "app fails to load") throw new SettingsError("offline", true);
      return {
        mountV1: (frame) => mountPanel(frame, readSettings(frame.settings)!, refuse),
      };
    },
  });
  const click = (selector: string) => host?.shadowRoot?.querySelector<HTMLElement>(selector)?.click();
  if (state === "closed") return;
  click(".launcher");
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (state === "menu") click(".menu-anchor button");
  if (state === "unavailable") click(".starter");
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
    state: { control: "inline-radio", options: ["closed", "open", "menu", "unavailable", "app fails to load"] },
    direction: { control: "inline-radio", options: ["ltr", "rtl"], description: "Direction of the page" },
  },
  args: { settings: "default", state: "open", direction: "ltr" },
} satisfies Meta<WebChatArgs>;

export default meta;
type Story = StoryObj<WebChatArgs>;

const phone = { viewport: { value: "mobile2", isRotated: false } };

export const Open: Story = {};
export const Closed: Story = { args: { state: "closed" } };
export const Menu: Story = { args: { state: "menu" } };
export const Unavailable: Story = { args: { state: "unavailable" } };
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
export const PhoneUnavailable: Story = { args: { state: "unavailable" }, globals: phone };
