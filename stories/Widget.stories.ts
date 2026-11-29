import type { Meta, StoryObj } from "@storybook/html-vite";

import type { WidgetConfig } from "../src/core/config";
import type { WidgetHandle } from "../src/core/mount";
import { mount } from "../src/core/mount";
import { fixtures } from "../src/dev/fixtures";

interface WidgetArgs {
  businessName: string;
  businessStatus: string;
  businessLogo: string;
  welcomeMessage: string;
  buttonLabel: string;
  brandName: string;
  orientation: "left" | "right";
  primary: string;
  secondary: string;
  foreGround: string;
  status: string;
  open: boolean;
  nudge: boolean;
  nudgeText: string;
}

const fromConfig = (config: WidgetConfig, extra: Partial<WidgetArgs> = {}): WidgetArgs => ({
  businessName: config.businessName,
  businessStatus: config.businessStatus,
  businessLogo: config.businessLogo ?? "",
  welcomeMessage: config.welcomeMessage,
  buttonLabel: config.buttonLabel,
  brandName: config.brandName,
  orientation: config.orientation ?? "right",
  ...config.colors,
  open: true,
  nudge: false,
  nudgeText: "Hey there! Need assistance?",
  ...extra,
});

const toConfig = (args: WidgetArgs): WidgetConfig => ({
  ...fixtures.default,
  businessName: args.businessName,
  businessStatus: args.businessStatus,
  businessLogo: args.businessLogo || null,
  welcomeMessage: args.welcomeMessage,
  buttonLabel: args.buttonLabel,
  brandName: args.brandName,
  orientation: args.orientation,
  colors: { primary: args.primary, secondary: args.secondary, foreGround: args.foreGround, status: args.status },
});

// Docs pages render several stories at once, so only tear down widgets whose host has left the page.
const live = new Set<WidgetHandle>();
const sweep = () => {
  for (const handle of live) {
    if (!handle.root.isConnected) {
      handle.destroy();
      live.delete(handle);
    }
  }
};

const meta = {
  title: "Widget",
  tags: ["autodocs"],
  render: (args) => {
    sweep();
    const host = document.createElement("div");
    host.style.cssText =
      "position:relative;height:680px;background:repeating-linear-gradient(45deg,#f6f5f2 0 12px,#efede8 12px 24px);overflow:hidden";
    const page = document.createElement("div");
    page.style.cssText = "position:absolute;inset:20px;";
    host.append(page);
    live.add(
      mount(page, toConfig(args), {
        inline: true,
        open: args.open,
        nudge: args.nudge ? { delayMs: 500, text: args.nudgeText } : false,
      }),
    );
    return host;
  },
  argTypes: {
    orientation: { control: "inline-radio", options: ["left", "right"] },
    welcomeMessage: { control: "text" },
    businessStatus: { description: '"online", "offline" or any custom text' },
    nudge: { description: "Nudge bubble (off in production until the API exposes a setting)" },
  },
  args: fromConfig(fixtures.default),
} satisfies Meta<WidgetArgs>;

export default meta;
type Story = StoryObj<WidgetArgs>;

export const Open: Story = {};
export const Closed: Story = { args: { open: false } };
export const Left: Story = { args: fromConfig(fixtures.left) };
export const Offline: Story = { args: fromConfig(fixtures.offline) };
export const CustomStatus: Story = { args: fromConfig(fixtures["custom-status"]) };
export const ColourScheme2: Story = { name: "Colour scheme 2", args: fromConfig(fixtures["scheme-2"]) };
export const ColourScheme3: Story = { name: "Colour scheme 3", args: fromConfig(fixtures["scheme-3"]) };
export const WhiteLabel: Story = { name: "White-label brand", args: fromConfig(fixtures["white-label"]) };
export const LongText: Story = { args: fromConfig(fixtures["long-text"]) };
export const NoLogo: Story = { args: fromConfig(fixtures["no-logo"]) };
export const BrokenLogo: Story = { args: fromConfig(fixtures["broken-logo"]) };
export const HtmlInText: Story = {
  name: "HTML in text (rendered as text)",
  args: fromConfig(fixtures["html-in-text"]),
};
export const Nudge: Story = { name: "Nudge bubble", args: { open: false, nudge: true } };
export const NudgeLeft: Story = {
  name: "Nudge bubble, left",
  args: fromConfig(fixtures.left, { open: false, nudge: true }),
};
export const Mobile: Story = {
  args: fromConfig(fixtures["long-text"]),
  globals: { viewport: { value: "mobile2", isRotated: false } },
};
