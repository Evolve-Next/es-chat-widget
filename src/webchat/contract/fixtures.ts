import type { WireSettings } from "./index";

/**
 * Sample GET /settings payloads for the dev page, Storybook and tests. Keys double as widget keys.
 * PROVISIONAL like the rest of this folder: API-1's published fixtures replace them.
 */
const full = {
  enabled: true,
  appearance: { name: "Acme Support", avatar_url: null, primary_color: "#2563EB", position: "right" },
  welcome: {
    message: "Hello! How can we help you?",
    starters: ["View pricing", "Book a demo", "Talk to sales", "Get support"],
  },
  features: { file_uploads: true, voice_notes: true, location: true },
  whatsapp: { enabled: true, url: "https://wa.me/919876543210" },
  branding: { name: "EasySocial" },
  privacy_url: "https://example.com/privacy",
  unavailable_message: "We're currently unavailable. Please try again later.",
} satisfies WireSettings;

export const wireFixtures = {
  default: full,
  left: { ...full, appearance: { ...full.appearance, position: "left" } },
  minimal: {
    enabled: true,
    appearance: { name: "Acme Support", avatar_url: null, primary_color: "#2563EB", position: "right" },
    welcome: { message: "Hello! How can we help you?", starters: [] },
    features: { file_uploads: false, voice_notes: false, location: false },
    whatsapp: { enabled: false, url: null },
    branding: { name: "EasySocial" },
    privacy_url: null,
    unavailable_message: "We're currently unavailable. Please try again later.",
  },
  avatar: { ...full, appearance: { ...full.appearance, avatar_url: "https://cdn.example.com/support.png" } },
  "white-label": {
    ...full,
    appearance: { ...full.appearance, name: "Digital Goods", primary_color: "#0F766E" },
    branding: { name: "MsgMaker" },
  },
  "no-brand": { ...full, branding: null },
  "light-colour": {
    ...full,
    appearance: { ...full.appearance, primary_color: "#FDE047", business_bubble_color: "#1E293B" },
  },
  formatted: {
    ...full,
    welcome: {
      message:
        "*Welcome to Acme* 👋\nWe reply _within minutes_, ~not days~.\nUse code `HELLO10` or see https://example.com/offers.",
      starters: ["View pricing", "Book a demo"],
    },
  },
  arabic: {
    ...full,
    appearance: { ...full.appearance, name: "متجر أكمي", position: "left" },
    welcome: {
      message: "*مرحبا!* كيف يمكننا مساعدتك؟\nاكتب لنا في أي وقت.",
      starters: ["عرض الأسعار", "حجز موعد", "Talk to sales", "الدعم"],
    },
    unavailable_message: "نحن غير متاحين حاليا. يرجى المحاولة لاحقا.",
  },
  "long-text": {
    ...full,
    appearance: { ...full.appearance, name: "The Extremely Long Business Name Private Limited, Surat" },
    welcome: {
      message:
        "Thanks for visiting our store.\n\nAsk us about orders, returns, bulk pricing or anything else. We usually reply within a few minutes during business hours (10am to 7pm IST, Monday to Saturday).\n\nhttps://example.com/a/very/long/address/that/does/not/fit/on/one/line?with=parameters&and=more",
      starters: [
        "I want to know about bulk pricing today",
        "Where is my order?",
        "Donaudampfschifffahrtsgesellschaftskapit",
        "Return or exchange a product",
      ],
    },
  },
  "html-in-text": {
    ...full,
    appearance: { ...full.appearance, name: "<b>Bold & Co</b>" },
    welcome: {
      message: '<img src=x onerror="alert(1)"> <script>alert(2)</script> javascript:alert(3)',
      starters: ["<i>View</i> pricing"],
    },
  },
  disabled: { ...full, enabled: false },
} satisfies Record<string, WireSettings>;

export type WireFixtureName = keyof typeof wireFixtures;
export const wireFixtureNames = Object.keys(wireFixtures) as WireFixtureName[];
