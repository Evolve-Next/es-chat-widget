/** W2 local fixture end-to-end. All real network deliberately intercepted. */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

const output = process.env.WEBCHAT_EVIDENCE_DIR ?? "/tmp/webchat-w2";
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.WEBCHAT_CHROMIUM,
  args: JSON.parse(process.env.WEBCHAT_CHROMIUM_ARGS ?? '["--no-sandbox","--disable-dev-shm-usage"]'),
});
const settings = {
  enabled: true,
  identity_scope: "business_fixture",
  appearance: { name: "Acme Support", avatar_url: null, primary_color: "#2563EB", position: "right" },
  welcome: { message: "Hello! How can we help you?", starters: ["Pricing", "Support"] },
  features: { file_uploads: true, voice_notes: false, location: false },
  whatsapp: { enabled: true, url: "https://wa.me/919876543210" },
  branding: { name: "EasySocial" },
  privacy_url: null,
  unavailable_message: "We're currently unavailable.",
};
let upgradeRequired = false;
const capability = {
  available: true,
  can_start: true,
  can_send: true,
  can_upload: true,
  can_react: true,
  can_submit_csat: true,
  retry_after: null,
};
const pos = { through_message_id: null, at: null };
const snapshot = (visitor) => ({
  cursor: "cur_" + visitor.events.length,
  sequence: visitor.events.length,
  unread_count: visitor.unread ?? 0,
  receipts: { visitor: { delivered: pos, read: pos }, business: { delivered: pos, read: pos } },
  reactions: [],
  interactions: [],
});
const history = (visitor) => ({
  messages: visitor.messages,
  pagination: { has_older: false, before: null, after: null },
  snapshot: snapshot(visitor),
});
const conversations = new Map(),
  posts = [],
  resets = [],
  eventsRead = [];
let firstLost = false;
let challengeAccepted = false;
let expiredSecret;
let rotatedKey = "old_key";
const liveSockets = [];
let allowLive = true;
const getOrCreate = (secret) => {
  if (!conversations.has(secret))
    conversations.set(secret, { messages: [], events: [], ids: new Map(), revoked: false });
  return conversations.get(secret);
};
const eventFor = (visitor, message) => {
  const sequence = visitor.events.length + 1;
  visitor.events.push({
    event: "message.created",
    event_id: "evt_" + sequence,
    sequence,
    cursor: "cur_" + sequence,
    occurred_at: message.created_at,
    data: message,
  });
  visitor.messages.push(message);
};
async function install(context, { blocked = false, live = false } = {}) {
  if (blocked)
    await context.addInitScript(() => {
      Storage.prototype.getItem = function () {
        throw new DOMException("Blocked", "SecurityError");
      };
      Storage.prototype.setItem = function () {
        throw new DOMException("Blocked", "SecurityError");
      };
    });
  await context.routeWebSocket("**/*", (ws) => {
    if (!live || !allowLive) {
      ws.close();
      return;
    }
    ws.send(
      "0" +
        JSON.stringify({
          sid: "fixture-engine",
          upgrades: [],
          pingInterval: 25000,
          pingTimeout: 20000,
          maxPayload: 100000,
        }),
    );
    ws.onMessage((raw) => {
      const frame = String(raw);
      if (frame.startsWith("40/webchat,")) {
        const auth = JSON.parse(frame.slice("40/webchat,".length));
        assert(["old_key", "new_key"].includes(auth.widget_key));
        const v = conversations.get(auth.visitor_secret);
        assert(v);
        ws.send('40/webchat,{"sid":"fixture-socket"}');
        ws.send(
          "42/webchat," +
            JSON.stringify([
              "conversation.ready",
              { data: { cursor: "cur_" + v.events.length, sequence: v.events.length } },
            ]),
        );
        liveSockets.push({ ws, secret: auth.visitor_secret });
      }
    });
  });
  await context.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      method = req.method();
    if (url.origin === "https://shop.fixture" && url.pathname === "/") {
      return route.fulfill({
        contentType: "text/html",
        body:
          '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Acme website</h1><p>Web chat fixture</p><script src="https://cdn.easysocial.in/webchat/v1/chat.js" data-widget-key="' +
          rotatedKey +
          '" async></script></body></html>',
      });
    }
    if (url.origin === "https://cdn.easysocial.in" && url.pathname.startsWith("/webchat/v1/")) {
      const name = url.pathname.split("/").at(-1);
      if (["chat.js", "chat-app.js"].includes(name))
        return route.fulfill({
          contentType: "application/javascript",
          headers: { "access-control-allow-origin": "*" },
          body: readFileSync(new URL("../dist-webchat/webchat/v1/" + name, import.meta.url)),
        });
    }
    if (url.hostname === "challenges.cloudflare.com" && url.pathname.includes("turnstile")) {
      return route.fulfill({
        contentType: "application/javascript",
        body: "window.turnstile={render(_el,opts){this.cb=opts.callback;return 'fixture';},execute(){this.cb('fixture-verification-proof');},remove(){}};",
      });
    }
    if (url.origin !== "https://api.easysocial.in" || !url.pathname.startsWith("/api/v1/webchat/"))
      return route.abort();
    const cors = {
      "access-control-allow-origin": "https://shop.fixture",
      "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
      "access-control-allow-headers": "Authorization,Content-Type,X-Widget-Key",
    };
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const response = (status, payload, success = status < 400) =>
      route.fulfill({
        status,
        headers: cors,
        json: { status, success, message: success ? "success" : "error", payload },
      });
    const path = url.pathname.replace("/api/v1/webchat", "");
    if (path === "/settings") return response(200, settings);
    if (path === "/availability")
      return upgradeRequired ? response(426, { code: "WIDGET_UPDATE_REQUIRED" }) : response(200, capability);
    const secret = req.headers().authorization?.replace(/^Bearer /, "");
    if (!secret) return response(401, { code: "INVALID_CREDENTIAL" });
    const v = conversations.get(secret);
    if (path === "/conversation" && method === "DELETE") {
      resets.push(secret);
      if (v) v.revoked = true;
      return response(200, {});
    }
    if (v?.revoked) return response(410, { code: "CONVERSATION_REVOKED" });
    if ((path === "/conversations" || path === "/messages") && method === "POST") {
      const payload = req.postDataJSON();
      posts.push({ secret, id: payload.client_message_id, text: payload.text?.body, path });
      if (payload.text?.body === "Challenge start" && !payload.verification_token)
        return response(403, { code: "VERIFICATION_REQUIRED", provider: "turnstile", site_key: "fixture-site-key" });
      if (payload.text?.body === "Challenge start") {
        assert.equal(payload.verification_token, "fixture-verification-proof");
        challengeAccepted = true;
      }
      if (payload.text?.body === "Expire now" && (!expiredSecret || expiredSecret === secret)) {
        expiredSecret = secret;
        return response(410, { code: "CONVERSATION_EXPIRED" });
      }
      const visitor = getOrCreate(secret);
      let ack = visitor.ids.get(payload.client_message_id);
      if (!ack) {
        const message = {
          id: "msg_" + (visitor.messages.length + 1),
          sender: "visitor",
          created_at: new Date().toISOString(),
          type: "text",
          text: { body: payload.text.body },
        };
        ack = { message_id: message.id, client_message_id: payload.client_message_id, accepted_at: message.created_at };
        visitor.ids.set(payload.client_message_id, ack);
        eventFor(visitor, message);
      }
      if (!firstLost) {
        firstLost = true;
        return route.abort("failed");
      }
      return response(201, ack);
    }
    if (!v) return response(401, { code: "INVALID_CREDENTIAL" });
    if (path === "/conversation")
      return response(200, {
        state: "active",
        expires_at: "2027-01-30T00:00:00Z",
        unread_count: v.unread ?? 0,
        can_send: true,
        can_upload: true,
        last_message_id: v.messages.at(-1)?.id ?? null,
        snapshot: snapshot(v),
      });
    if (path === "/messages") return response(200, history(v));
    if (path === "/unread")
      return response(200, { unread_count: v.unread ?? 0, last_message_id: v.messages.at(-1)?.id ?? null });
    if (path === "/events") {
      const after = Number(url.searchParams.get("after")?.replace(/^cur_/, "") ?? "NaN");
      assert(Number.isInteger(after));
      eventsRead.push(after);
      const events = v.events.filter((e) => e.sequence > after);
      return response(200, { events, pagination: { after: "cur_" + v.events.length, has_more: false } });
    }
    return response(400, { code: "INVALID_REQUEST" });
  });
}
const open = async (page) => {
  await page.goto("https://shop.fixture/");
  await page.getByRole("button", { name: /Open chat/ }).click();
  await page.getByRole("dialog", { name: "Acme Support" }).waitFor();
};
const send = async (page, text) => {
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
};
const finish = async (page, label) => {
  await page.screenshot({ path: output + "/" + label + ".png" });
};
try {
  const viewport = { width: 1280, height: 800 };
  const context = await browser.newContext({ viewport, recordVideo: { dir: output, size: viewport } });
  await install(context);
  const a = await context.newPage(),
    b = await context.newPage();
  await Promise.all([open(a), open(b)]);
  assert.equal(await a.evaluate(() => localStorage.length), 0);
  await Promise.all([send(a, "First intentional message"), send(b, "Second intentional message")]);
  await a.getByText("First intentional message", { exact: true }).waitFor();
  await a.getByLabel("Sent", { exact: true }).first().waitFor({ timeout: 15000 });
  await b.getByLabel("Sent", { exact: true }).first().waitFor({ timeout: 15000 });
  for (let n = 0; n < 100 && posts.filter((p) => p.text?.includes("intentional")).length < 3; n++)
    await a.waitForTimeout(100);
  const relevant = posts.filter((p) => p.text?.includes("intentional"));
  assert.equal(new Set(relevant.map((p) => p.secret)).size, 1);
  assert.equal(new Set(relevant.map((p) => p.id)).size, 2);
  if (relevant.length < 3)
    console.log(
      "fixture retry diagnostic",
      relevant.map((p) => ({ id: p.id, text: p.text, path: p.path })),
      await a.getByRole("dialog").innerText(),
      await b.getByRole("dialog").innerText(),
    );
  assert(relevant.length >= 3, "response lost and retried original ID");
  const secret = relevant[0].secret,
    visitor = conversations.get(secret);
  assert.equal(visitor.ids.size, 2);
  await finish(a, "w2-conversation");
  const missed = {
    id: "msg_business_3",
    sender: "business",
    created_at: new Date().toISOString(),
    type: "text",
    text: { body: "Recovered after the transport disconnected." },
  };
  eventFor(visitor, missed);
  visitor.unread = 1;
  await a.getByText(missed.text.body, { exact: true }).waitFor({ timeout: 20000 });
  assert(eventsRead.length > 0, "HTTP fallback recovered a durable event");
  await finish(a, "w2-recovered");
  rotatedKey = "new_key";
  await a.reload();
  await a.getByRole("button", { name: /Open chat/ }).click();
  await a.getByText(missed.text.body, { exact: true }).waitFor({ timeout: 15000 });
  await finish(a, "w2-rotated-key");
  a.on("dialog", (d) => d.accept());
  await a.getByText("⋯", { exact: true }).click();
  await a.getByRole("button", { name: "Start new chat" }).click();
  await a.getByRole("button", { name: "Pricing" }).waitFor();
  await b.getByRole("button", { name: "Pricing" }).waitFor({ timeout: 10000 });
  assert(resets.includes(secret));
  await finish(a, "w2-reset");
  await send(a, "Fresh conversation");
  await a.getByLabel("Sent", { exact: true }).waitFor({ timeout: 15000 });
  assert.notEqual(posts.at(-1).secret, secret);
  await send(a, "Expire now");
  await a.getByText(/This chat has expired/).waitFor({ timeout: 10000 });
  assert.equal(await a.getByRole("textbox", { name: "Message" }).inputValue(), "Expire now");
  await finish(a, "w2-expired");
  await a.getByRole("button", { name: "Send message" }).click();
  await a.getByLabel("Sent", { exact: true }).waitFor({ timeout: 10000 });
  assert.notEqual(posts.at(-1).secret, expiredSecret);
  await a.getByText("⋯", { exact: true }).click();
  await a.getByRole("button", { name: "Start new chat" }).click();
  await a.getByRole("button", { name: "Pricing" }).waitFor();
  await send(a, "Challenge start");
  await a.getByLabel("Sent", { exact: true }).waitFor({ timeout: 12000 });
  assert(challengeAccepted);
  const challenges = posts.filter((p) => p.text === "Challenge start");
  assert.equal(new Set(challenges.map((p) => p.id)).size, 1);
  assert.equal(new Set(challenges.map((p) => p.secret)).size, 1);
  await finish(a, "w2-challenge-recovered");
  const av = a.video(),
    bv = b.video();
  await context.close();
  console.log("desktop", await av.path(), "sibling", await bv.path());
  const small = { width: 390, height: 844 };
  const mobile = await browser.newContext({ viewport: small, recordVideo: { dir: output, size: small } });
  await install(mobile, { blocked: true });
  const c = await mobile.newPage();
  await open(c);
  await send(c, "Storage is blocked");
  await c.getByLabel("Sent", { exact: true }).waitFor({ timeout: 15000 });
  await c.getByText(/Browser storage is unavailable/).waitFor();
  await finish(c, "w2-blocked-storage");
  const cv = c.video();
  await mobile.close();
  console.log("mobile", await cv.path());
  const liveContext = await browser.newContext({ viewport, recordVideo: { dir: output, size: viewport } });
  await install(liveContext, { live: true });
  const d = await liveContext.newPage();
  await open(d);
  await send(d, "Live transport");
  await d.getByLabel("Sent", { exact: true }).waitFor({ timeout: 15000 });
  for (let i = 0; i < 100 && !liveSockets.length; i++) await d.waitForTimeout(100);
  assert(liveSockets.length > 0, "Socket.IO fixture handshake completed");
  const active = liveSockets.at(-1),
    lv = conversations.get(active.secret);
  eventFor(lv, {
    id: "msg_live_duplicate",
    sender: "business",
    created_at: new Date().toISOString(),
    type: "text",
    text: { body: "One live reply." },
  });
  const packet = lv.events.at(-1),
    { event, ...wire } = packet;
  const data = "42/webchat," + JSON.stringify([event, wire]);
  active.ws.send(data);
  active.ws.send(data);
  await d.getByText("One live reply.", { exact: true }).waitFor();
  assert.equal(await d.getByText("One live reply.", { exact: true }).count(), 1);
  eventFor(lv, {
    id: "msg_after_socket",
    sender: "business",
    created_at: new Date().toISOString(),
    type: "text",
    text: { body: "Recovered after socket-to-HTTP change." },
  });
  allowLive = false;
  active.ws.close();
  await d.getByText("Recovered after socket-to-HTTP change.", { exact: true }).waitFor({ timeout: 20000 });
  assert.equal(await d.getByText("One live reply.", { exact: true }).count(), 1);
  await finish(d, "w2-transport-change");
  upgradeRequired = true;
  await d.getByRole("button", { name: "Minimize chat" }).last().click();
  await d.getByRole("button", { name: /Open chat/ }).click();
  await d.getByText(/Please refresh this page/).waitFor();
  assert(await d.getByRole("button", { name: "Send message" }).isDisabled());
  await finish(d, "w2-update-required");
  const dv = d.video();
  await liveContext.close();
  console.log("transport", await dv.path());
  console.log(
    "W2 fixture browser journeys passed:",
    posts.length,
    "posts, stable retry and scope, durable HTTP recovery, cross-tab reset, storage fallback",
  );
} finally {
  await browser.close();
}
