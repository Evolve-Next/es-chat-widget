import { describe, expect, it } from "vitest";

import errors from "../../../contract/webchat/v1/fixtures/visitor/errors.json";
import oldApi from "../../../contract/webchat/v1/fixtures/visitor/old_api.json";
import examples from "../../../contract/webchat/v1/fixtures/visitor/settings.json";
import limits from "../../../contract/webchat/v1/limits.json";
import { $defs as schemas } from "../../../contract/webchat/v1/schemas.json";
import { publicRequest, readLauncher, readResponse, readSettings } from "../../../src/webchat/contract";
import { readEvents, readFrame, readHistory } from "../../../src/webchat/contract/visitor";
import { DEFAULT_LAUNCHER, DEFAULT_SETTINGS } from "../../../src/webchat/settings";

it("nothing on the socket is binary: `build-webchat.mjs` leaves that half of Socket.IO out of app.js", () => {
  const seen = new Set<string>();
  const walk = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    // The words in a description are no format
    const text = JSON.stringify(schemas[name as keyof typeof schemas], (key, value: unknown) =>
      key === "description" ? undefined : value,
    );
    expect(text, name).not.toMatch(/binary|contentEncoding|contentMediaType|base64/i);
    for (const [, next] of text.matchAll(/"#\/\$defs\/(\w+)"/g)) walk(next!);
  };
  for (const name of ["SocketAuth", "SocketVisitorEvent", "SocketServerEvent", "SocketConnectError"]) walk(name);
  // It did follow the references
  expect(seen.size).toBeGreaterThan(10);
});

describe("publicRequest", () => {
  it("sends the widget key in a header, never in the URL", () => {
    expect(publicRequest("https://api.easysocial.in/", "wc_1", "settings")).toEqual({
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

  it.each(Object.entries(examples))("pinned settings answer %s: gives the payload", (_, answer) => {
    expect(readResponse(answer.status, answer)).toEqual({ ok: true, payload: answer.payload });
  });

  // Written out, so that a new code in the contract is looked at before it is retried or not
  const RETRIED = [
    "MESSAGE_RATE_LIMITED",
    "UPLOAD_RATE_LIMITED",
    "CHAT_UNAVAILABLE",
    "UPLOAD_UNAVAILABLE",
    "SERVICE_UNAVAILABLE",
    "SERVICE_UNAVAILABLE_with_retry_after",
  ];
  it.each(Object.entries(errors))("pinned error %s", (name, answer) => {
    const seconds = "retry_after" in answer.payload ? answer.payload.retry_after : 0;
    expect(readResponse(answer.status, answer)).toEqual({
      ok: false,
      retryable: RETRIED.includes(name),
      retryAfterMs: seconds * 1000,
      reason: `${answer.status} ${answer.payload.code}`,
    });
  });

  it("an API without Web chat is a permanent failure", () => {
    const answer = oldApi.route_not_deployed;
    expect(readResponse(answer.status, answer)).toEqual({
      ok: false,
      retryable: false,
      retryAfterMs: 0,
      reason: "404",
    });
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

describe("readLauncher", () => {
  it.each(Object.entries(examples))("reads the same as readSettings from the pinned example %s", (_, { payload }) => {
    const { name, primaryColor, side } = readSettings(payload)!;
    expect(readLauncher(payload)).toEqual({ name, primaryColor, side });
  });
});

describe("readSettings", () => {
  it.each(Object.entries(examples))("reads every field of the pinned example %s", (_, { payload }) => {
    const { appearance, welcome, whatsapp } = payload;
    const { visitor_bubble_color = null, business_bubble_color = null } = appearance as Record<string, string | null>;
    expect(readSettings(payload)).toEqual({
      name: appearance.name,
      colorScheme: "auto",
      avatarUrl: appearance.avatar_url,
      primaryColor: appearance.primary_color,
      visitorBubbleColor: visitor_bubble_color ?? appearance.primary_color,
      businessBubbleColor: business_bubble_color ?? null,
      side: appearance.position,
      welcomeMessage: welcome.message,
      starters: welcome.starters,
      whatsappUrl: whatsapp.url,
      brandName: payload.branding?.name ?? null,
      privacyUrl: payload.privacy_url,
      unavailableMessage: payload.unavailable_message,
    });
  });

  it("reads the bubble colours, and takes null or nothing as the default", () => {
    expect(readSettings(examples.full.payload)).toMatchObject({
      visitorBubbleColor: "#1D4ED8",
      businessBubbleColor: "#F3F4F6",
    });
    const defaults = { visitorBubbleColor: "#2563EB", businessBubbleColor: null };
    expect(readSettings(examples.minimal.payload)).toMatchObject(defaults);
    expect(readSettings(examples.decision_example.payload)).toMatchObject(defaults);
    const branded = { enabled: true, appearance: { primary_color: "#0F766E", visitor_bubble_color: null } };
    expect(readSettings(branded)?.visitorBubbleColor).toBe("#0F766E");
  });

  it("keeps texts whole at the contract's limits, which count an emoji as one character", () => {
    const emoji = (characters: number) => "😀".repeat(characters);
    const starters = Array.from({ length: limits.starters }, (_, index) => index + emoji(limits.starter - 1));
    const payload = {
      enabled: true,
      appearance: { name: emoji(limits.display_name) },
      welcome: { message: emoji(limits.welcome_message), starters },
      unavailable_message: emoji(limits.unavailable_message),
    };
    expect(readSettings(payload)).toMatchObject({
      name: payload.appearance.name,
      welcomeMessage: payload.welcome.message,
      starters,
      unavailableMessage: payload.unavailable_message,
    });
    const tooMany = { ...payload, welcome: { starters: [...starters, "one more"] } };
    expect(readSettings(tooMany)?.starters).toEqual(starters);
  });

  it("falls back to the agreed defaults when the API sends nothing but enabled", () => {
    expect(readSettings({ enabled: true, something_new: 1 })).toEqual({
      ...DEFAULT_LAUNCHER,
      ...DEFAULT_SETTINGS,
      visitorBubbleColor: DEFAULT_LAUNCHER.primaryColor,
      businessBubbleColor: null,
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

it.each(["light", "dark", "auto", null, undefined, "blue"])(
  "reads the website colour preference %j",
  (color_scheme) => {
    expect(readSettings({ enabled: true, appearance: { color_scheme } })?.colorScheme).toBe(
      color_scheme === "light" || color_scheme === "dark" ? color_scheme : "auto",
    );
  },
);

it.each([
  [" Ada ", "Ada"],
  [" ", undefined],
  [false, undefined],
  [undefined, undefined],
])("reads the author %j in history and live messages", (sender_name, senderName) => {
  const data = { id: "m1", sender: "business", sender_name, type: "text", text: { body: "In stock." } };
  const frame = { event: "message.created", sequence: 1, data };
  const message = readHistory({ messages: [data] })!.messages[0]!;
  expect(message.senderName).toBe(senderName);
  expect(readFrame(frame)).toMatchObject({ what: { kind: "created", message } });
  expect(readEvents({ events: [frame], pagination: { after: "next" } })?.changes).toEqual([readFrame(frame)]);
});
