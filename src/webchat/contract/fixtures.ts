/**
 * Sample answers of GET /settings for the dev page, Storybook and tests: the examples of the pinned contract, and
 * variations of them for what those do not show. A test checks each one against the contract's schema.
 */
import errors from "../../../contract/webchat/v1/fixtures/visitor/errors.json" with { type: "json" };
import examples from "../../../contract/webchat/v1/fixtures/visitor/settings.json" with { type: "json" };
import type { WireSettings } from "./index";

const { decision_example, full, minimal, white_label, white_label_without_brand, unicode_at_limit } = examples;

/** The decision's example without its picture, which would be one more request. */
const standard = {
  ...decision_example.payload,
  appearance: { ...decision_example.payload.appearance, avatar_url: null },
};

/** Payloads by name. The names double as widget keys. */
export const wireFixtures = {
  default: standard,
  decision_example: decision_example.payload,
  full: full.payload,
  minimal: minimal.payload,
  white_label: white_label.payload,
  white_label_without_brand: white_label_without_brand.payload,
  unicode_at_limit: unicode_at_limit.payload,
  "light-colour": {
    ...standard,
    appearance: { ...standard.appearance, primary_color: "#FDE047", business_bubble_color: "#1E293B" },
  },
  formatted: {
    ...standard,
    welcome: {
      message:
        "*Welcome to Acme* 👋\nWe reply _within minutes_, ~not days~.\nUse code `HELLO10` or see https://example.com/offers.",
      starters: ["View pricing", "Book a demo"],
    },
  },
  arabic: {
    ...standard,
    appearance: { ...standard.appearance, name: "متجر أكمي", position: "left" },
    welcome: {
      message: "*مرحبا!* كيف يمكننا مساعدتك؟\nاكتب لنا في أي وقت.",
      starters: ["عرض الأسعار", "حجز موعد", "Talk to sales", "الدعم"],
    },
    unavailable_message: "نحن غير متاحين حاليا. يرجى المحاولة لاحقا.",
  },
  "long-text": {
    ...standard,
    appearance: { ...standard.appearance, name: "The Extremely Long Business Name Private Limited, Surat" },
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
    ...standard,
    appearance: { ...standard.appearance, name: "<b>Bold & Co</b>" },
    welcome: {
      message: '<img src=x onerror="alert(1)"> <script>alert(2)</script> javascript:alert(3)',
      starters: ["<i>View</i> pricing"],
    },
  },
} satisfies Record<string, WireSettings>;

export type WireFixtureName = keyof typeof wireFixtures;
export const wireFixtureNames = Object.keys(wireFixtures) as WireFixtureName[];

/** The whole answer to one widget key. An unknown key is answered like a switched-off chat, as the API does. */
export const answerSettings = (widgetKey: string) =>
  widgetKey in wireFixtures
    ? { ...decision_example, payload: wireFixtures[widgetKey as WireFixtureName] }
    : errors.CHANNEL_DISABLED;
