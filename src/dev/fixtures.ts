import type { WidgetConfig } from "../core/config";

/**
 * Sample widget configs for the dev server, the mock API, Storybook and tests.
 * Keys double as widget tokens for {@link fixtureConfigSource} and the dev server's mock `/api/v1/whatsapp-widget/data`.
 */
const base: WidgetConfig = {
  brandName: "EASYSOCIAL.IO",
  businessId: 2,
  businessLogo: "/fixtures/whatsapp-dp.svg",
  businessName: "EasySocial",
  businessStatus: "online",
  buttonLabel: "Start Chat",
  preTypedMessage: "Learn More About EasySocial",
  buttonLink: "https://wa.me/917229970970?text=Learn%20More%20About%20EasySocial",
  colors: { primary: "#ffffff", secondary: "#00CD39", foreGround: "#266256", status: "#00cd39" },
  welcomeMessage: "Hi there\nHow can I help you?",
  orientation: "right",
};

export const fixtures = {
  default: base,
  left: { ...base, orientation: "left" },
  offline: { ...base, businessStatus: "offline", colors: { ...base.colors, status: "#ffa500" } },
  "custom-status": { ...base, businessStatus: "Replies within an hour" },
  "scheme-2": { ...base, colors: { ...base.colors, primary: "#FDFDFD", secondary: "#266256", foreGround: "#00CD39" } },
  "scheme-3": { ...base, colors: { ...base.colors, secondary: "#21D8E3", foreGround: "#2050AC" } },
  "white-label": { ...base, brandName: "MSGMAKER", businessName: "Digital Goods" },
  "long-text": {
    ...base,
    businessName: "The Extremely Long Business Name Private Limited",
    welcomeMessage:
      "Hi there 👋\nThanks for visiting our store.\n\nAsk us about orders, returns, bulk pricing or anything else — we usually reply within a few minutes during business hours (10am–7pm IST, Mon–Sat).",
    buttonLabel: "Chat on WhatsApp",
  },
  "no-logo": { ...base, businessLogo: null },
  "broken-logo": { ...base, businessLogo: "https://cdn.e-so.in/does-not-exist.png" },
  "html-in-text": {
    ...base,
    businessName: "<b>Bold & Co</b>",
    welcomeMessage: '<img src=x onerror="alert(1)">\nShown as text, not HTML',
  },
} satisfies Record<string, WidgetConfig>;

export type FixtureName = keyof typeof fixtures;
export const fixtureNames = Object.keys(fixtures) as FixtureName[];
