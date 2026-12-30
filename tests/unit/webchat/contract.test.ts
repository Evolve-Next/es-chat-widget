import { describe, expect, it } from "vitest";

import { readResponse, readSettings, settingsRequest } from "../../../src/webchat/contract";
import { wireFixtures } from "../../../src/webchat/contract/fixtures";
import { DEFAULT_SETTINGS } from "../../../src/webchat/settings";

describe("settingsRequest", () => {
  it("sends the widget key in a header, never in the URL", () => {
    expect(settingsRequest("https://api.easysocial.in/", "wc_1")).toEqual({
      url: "https://api.easysocial.in/api/v1/webchat/settings",
      headers: { "X-Widget-Key": "wc_1" },
    });
  });
});

describe("readResponse", () => {
  const envelope = (payload: unknown, success = true) => ({ status: 200, success, message: "", payload });

  it("unwraps the payload of a successful envelope", () => {
    expect(readResponse(200, envelope({ enabled: true }))).toEqual({ ok: true, payload: { enabled: true } });
  });

  it.each([null, "hi", [], {}, { success: true }, envelope(null), envelope("x"), envelope({}, false)])(
    "treats a 200 that is no envelope as a permanent failure: %j",
    (body) => expect(readResponse(200, body)).toMatchObject({ ok: false, retryable: false }),
  );

  it.each([
    [400, false],
    [401, false],
    [403, false],
    [404, false],
    [408, true],
    [429, true],
    [500, true],
    [503, true],
  ])("%i: retryable %s", (status, retryable) => {
    expect(readResponse(status, null)).toMatchObject({ ok: false, retryable });
  });

  it("reads the stable code and the server's retry delay", () => {
    expect(readResponse(429, envelope({ code: "MESSAGE_RATE_LIMITED", retry_after: 12 }, false))).toEqual({
      ok: false,
      retryable: true,
      retryAfterMs: 12_000,
      reason: "429 MESSAGE_RATE_LIMITED",
    });
  });
});

describe("readSettings", () => {
  it("reads every field of the decision's example", () => {
    expect(readSettings(wireFixtures.avatar)).toEqual({
      name: "Acme Support",
      avatarUrl: "https://cdn.example.com/support.png",
      primaryColor: "#2563EB",
      businessBubbleColor: DEFAULT_SETTINGS.businessBubbleColor,
      side: "right",
      welcomeMessage: "Hello! How can we help you?",
      starters: ["View pricing", "Book a demo", "Talk to sales", "Get support"],
      whatsappUrl: "https://wa.me/919876543210",
      brandName: "EasySocial",
      privacyUrl: "https://example.com/privacy",
      unavailableMessage: "We're currently unavailable. Please try again later.",
    });
  });

  it("falls back to the agreed defaults when the API sends nothing but enabled", () => {
    expect(readSettings({ enabled: true, something_new: 1 })).toEqual({
      ...DEFAULT_SETTINGS,
      avatarUrl: null,
      side: "right",
      starters: [],
      whatsappUrl: null,
      brandName: null,
      privacyUrl: null,
    });
  });

  it.each([null, undefined, "x", [], {}, { enabled: false }, { enabled: "true" }])("stays hidden for %j", (payload) =>
    expect(readSettings(payload)).toBeNull(),
  );

  it("survives fields of the wrong type", () => {
    const odd = { enabled: true, appearance: 5, welcome: { starters: "a", message: 3 }, whatsapp: [], branding: "x" };
    expect(readSettings(odd)).toMatchObject({ starters: [], whatsappUrl: null, brandName: null });
  });

  it("keeps at most four starters and drops empty ones", () => {
    const welcome = { starters: ["a", " ", "b", "c", "d", "e"] };
    expect(readSettings({ enabled: true, welcome })?.starters).toEqual(["a", "b", "c", "d"]);
  });

  it.each(["javascript:alert(1)", "http://example.com", "//example.com", "data:text/html,x", ""])(
    "accepts https addresses only, not %j",
    (url) => {
      const wire = {
        enabled: true,
        privacy_url: url,
        appearance: { avatar_url: url },
        whatsapp: { enabled: true, url },
      };
      expect(readSettings(wire)).toMatchObject({ privacyUrl: null, avatarUrl: null, whatsappUrl: null });
    },
  );

  it("offers WhatsApp only while the business has it enabled", () => {
    const url = "https://wa.me/919876543210";
    expect(readSettings({ enabled: true, whatsapp: { enabled: false, url } })?.whatsappUrl).toBeNull();
  });
});
