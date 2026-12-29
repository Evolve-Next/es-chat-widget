/** W3 actual browser UI/transport tests against synthetic local fixtures; all external network aborted. */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

const output = process.env.WEBCHAT_EVIDENCE_DIR ?? "/tmp/webchat-w3";
mkdirSync(output, { recursive: true });
const shared = JSON.parse(readFileSync(new URL("../tests/fixtures/webchat-v1.json", import.meta.url), "utf8"));
const bytes = JSON.parse(readFileSync(new URL("../tests/fixtures/webchat-media-bytes.json", import.meta.url), "utf8"));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.WEBCHAT_CHROMIUM,
  args: [
    ...JSON.parse(process.env.WEBCHAT_CHROMIUM_ARGS ?? '["--no-sandbox","--disable-dev-shm-usage"]'),
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});
const settings = {
  ...structuredClone(shared.http.settings.payload),
  appearance: {
    name: "Acme Studio",
    avatar_url: null,
    primary_color: "#173a31",
    position: "right",
    visitor_bubble_color: "#315c50",
    business_bubble_color: "#e5eee7",
  },
  branding: { name: "EasySocial" },
  privacy_url: "https://studio.fixture/privacy",
  welcome: {
    message: "Welcome to Acme Studio. What are you looking for today?",
    starters: ["Explore services", "Get a quote", "Talk to the team", "Ask a question"],
  },
};
const pos = { through_message_id: null, at: null };
const states = new Map(),
  files = new Map(),
  transfers = [],
  fileReads = [],
  admitted = new Map(),
  transferredBytes = new Map(),
  sent = [],
  cancels = [];
let maxActive = 0,
  active = 0,
  uploadsEnabled = true,
  fixtureOwner,
  firstSubmission;
let permissions = { can_start: true, can_send: true, can_react: true, can_submit_csat: true };
const fixtureMessages = () => {
  const time = new Date().toISOString();
  const originals = shared.public_messages
    .filter((m) => m.sender === "business")
    .map((m) => ({ ...structuredClone(m), created_at: time }));
  const mediaIds = originals.filter((m) => ["image", "document"].includes(m.type)).map((m) => m[m.type].id);
  for (const id of mediaIds) {
    const doc = originals.find((m) => m[m.type]?.id === id);
    files.set(
      id,
      doc.type === "image"
        ? { mime: "image/png", data: Buffer.from(bytes["art.png"], "base64") }
        : { mime: "application/pdf", data: Buffer.from("%PDF-1.4 synthetic fixture only") },
    );
  }
  const image = originals.find((m) => m.type === "image");
  if (image?.image.thumbnail_id)
    files.set(image.image.thumbnail_id, { mime: "image/png", data: Buffer.from(bytes["art.png"], "base64") });
  files.set("video_fixture", { mime: "video/mp4", data: Buffer.from(bytes["sample.mp4"], "base64") });
  files.set("audio_fixture", { mime: "audio/wav", data: Buffer.from(bytes["sample.wav"], "base64") });
  return [
    ...originals,
    {
      id: "msg_video",
      sender: "business",
      created_at: time,
      type: "video",
      video: {
        id: "video_fixture",
        caption: "A sample product walkthrough",
        content_type: "video/mp4",
        size: 20000,
        duration_seconds: 2,
        playback_id: "video_fixture",
      },
    },
    {
      id: "msg_audio",
      sender: "business",
      created_at: time,
      type: "audio",
      audio: { id: "audio_fixture", content_type: "audio/wav", size: 10000, duration_seconds: 1, voice: true },
    },
    {
      id: "msg_location",
      sender: "business",
      created_at: time,
      type: "location",
      location: { latitude: 28.6129, longitude: 77.2295, name: "Sample studio", address: "New Delhi" },
    },
    {
      id: "msg_revoked",
      sender: "business",
      created_at: time,
      type: "document",
      document: { id: "revoked_file", filename: "Revoked document.pdf", content_type: "application/pdf", size: 2000 },
    },
    {
      id: "msg_unsafe",
      sender: "business",
      created_at: time,
      type: "text",
      text: { body: "*Safe bold* <script>never execute</script> javascript:alert(1)" },
    },
    {
      id: "msg_badlink",
      sender: "business",
      created_at: time,
      type: "interactive",
      interactive: {
        type: "cta_url",
        body: { text: "Unsafe link example" },
        action: { name: "cta_url", parameters: { display_text: "Do not open", url: "javascript:alert(1)" } },
      },
    },
  ];
};
const snapshot = (v) => ({
  cursor: "cur_" + v.sequence,
  sequence: v.sequence,
  unread_count: 0,
  receipts: { visitor: { delivered: pos, read: pos }, business: { delivered: pos, read: pos } },
  reactions: v.reactions,
  interactions: v.messages
    .filter((x) => x.sender === "business" && x.interaction)
    .map((m) => ({ message_id: m.id, interaction: m.interaction })),
});
const history = (v) => ({
  messages: v.messages,
  pagination: { has_older: false, before: null, after: null },
  snapshot: snapshot(v),
});
const findTitle = (m, id) => {
  const a = m.interactive.action;
  if (m.interactive.type === "button") return a.buttons.find((x) => x.reply.id === id)?.reply.title;
  if (m.interactive.type === "list") return a.sections.flatMap((s) => s.rows).find((x) => x.id === id)?.title;
  return (a.dates ?? a.options)?.find((x) => x.id === id)?.title;
};
async function install(context, { denyVoice = false, delayLocation = false } = {}) {
  if (delayLocation)
    await context.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (success) => {
        window.__delayedLocation = () => success({ coords: { latitude: 28.61, longitude: 77.23 } });
      };
    });
  if (denyVoice)
    await context.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Denied", "NotAllowedError"));
    });
  await context.routeWebSocket("**/*", (ws) => ws.close());
  await context.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      method = req.method();
    if (url.origin === "https://studio.fixture" && url.pathname === "/") {
      return route.fulfill({
        contentType: "text/html",
        body: '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:36px;background:#ecf2ec;color:#12382f;font:16px system-ui}main{max-width:650px;margin:50px 0}h1{font-size:clamp(32px,5vw,64px);line-height:1.1;letter-spacing:-.06em;margin:0 0 24px}p{font-size:18px;line-height:1.5}header{font-weight:800;letter-spacing:.08em}article{background:#fff;padding:24px;border-radius:20px;max-width:360px;margin-top:30px}</style></head><body><header>ACME STUDIO</header><main><h1>A little more room to grow.</h1><p>Independent design and creative services. Explore our work or chat with the team.</p><article><strong>Sample service catalogue</strong><p>Local product fixture for UI review.</p></article></main><script src="https://cdn.easysocial.in/webchat/v1/chat.js" data-widget-key="wc_fixture" async></script></body></html>',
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
    if (url.hostname === "cdn.example.com") return route.abort();
    const cors = {
      "access-control-allow-origin": "https://studio.fixture",
      "access-control-allow-methods": "GET,POST,DELETE,PUT,OPTIONS",
      "access-control-allow-headers": "Authorization,Content-Type,X-Widget-Key,x-goog-content-length-range",
    };
    if (url.origin === "https://storage.fixture") {
      if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      const headers = await req.allHeaders();
      assert.equal(headers.authorization, undefined);
      assert.equal(headers["x-widget-key"], undefined);
      const id = url.pathname.split("/").at(-1);
      transfers.push(id);
      transferredBytes.set(id, req.postDataBuffer());
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 150));
      active--;
      return route.fulfill({ status: 200, headers: cors });
    }
    if (url.origin !== "https://api.easysocial.in" || !url.pathname.startsWith("/api/v1/webchat/"))
      return route.abort();
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const response = (status, payload) =>
      route.fulfill({
        status,
        headers: cors,
        json: { status, success: status < 400, message: status < 400 ? "success" : "error", payload },
      });
    const path = url.pathname.replace("/api/v1/webchat", "");
    const secret = req.headers().authorization?.replace(/^Bearer /, "");
    const v = states.get(secret);
    if (path === "/settings") return response(200, settings);
    if (path === "/availability")
      return response(200, {
        available: permissions.can_send,
        ...permissions,
        can_upload: !!v && uploadsEnabled && permissions.can_send,
        retry_after: null,
      });
    if (!secret) return response(401, { code: "INVALID_CREDENTIAL" });
    if (path === "/conversations" && method === "POST") {
      const b = req.postDataJSON();
      firstSubmission = b;
      const v = {
        messages: [
          { id: "msg_first", sender: "visitor", created_at: new Date().toISOString(), type: "text", text: b.text },
          ...fixtureMessages(),
        ],
        reactions: [],
        uploads: new Map(),
        events: [],
        sequence: 0,
      };
      v.sequence = v.messages.length;
      states.set(secret, v);
      fixtureOwner = secret;
      return response(201, {
        message_id: "msg_first",
        client_message_id: b.client_message_id,
        accepted_at: v.messages[0].created_at,
      });
    }
    if (!v) return response(401, { code: "INVALID_CREDENTIAL" });
    if (path === "/messages" && method === "POST") {
      const b = req.postDataJSON();
      sent.push(b);
      const old = admitted.get(b.client_message_id);
      if (old) {
        assert.deepEqual(b, old.body);
        return response(201, old.ack);
      }
      const id = "msg_sent_" + sent.length,
        time = new Date().toISOString();
      if (b.type === "interactive") {
        const prompt = v.messages.find((m) => m.id === b.reply_to);
        if (!prompt || prompt.interaction.state !== "pending") return response(409, { code: "STALE_INTERACTION" });
        const action = b.interactive[b.interactive.type],
          title = findTitle(prompt, action.id);
        assert(title);
        const selection = {
          ...prompt.interaction,
          state: "selected",
          selected_option_id: action.id,
          selected_title: title,
        };
        for (const alias of v.messages)
          if (alias.interaction?.interaction_id === selection.interaction_id) alias.interaction = selection;
        v.messages.push({
          id,
          sender: "visitor",
          created_at: time,
          type: "interactive",
          reply_to: prompt.id,
          interactive: { type: b.interactive.type, [b.interactive.type]: { id: action.id, title } },
          interaction: prompt.interaction,
        });
      } else if (b.type === "reaction") {
        v.reactions = v.reactions.filter((r) => r.message_id !== b.reaction.message_id);
        if (b.reaction.emoji)
          v.reactions.push({ message_id: b.reaction.message_id, visitor: b.reaction.emoji, business: null });
      } else if (["image", "audio", "video", "document"].includes(b.type)) {
        assert(uploadsEnabled);
        const upload = [...v.uploads.values()].find((u) => "media_" + u.id === b[b.type].id);
        assert(upload?.ready, "Message requires completed verified upload");
        assert(transferredBytes.get(upload.id)?.length, "Actual selected file bytes reached storage");
        v.messages.push({
          id,
          sender: "visitor",
          created_at: time,
          type: b.type,
          [b.type]: {
            ...b[b.type],
            filename: upload.filename,
            content_type: upload.content_type,
            size: upload.size,
            duration_seconds: 1,
          },
        });
        files.set("media_" + upload.id, {
          mime: upload.content_type,
          data: transferredBytes.get(upload.id),
        });
      } else v.messages.push({ id, sender: "visitor", created_at: time, type: b.type, [b.type]: b[b.type] });
      const seq = ++v.sequence;
      v.events.push({
        event: b.type === "reaction" ? "message.reaction" : "message.created",
        event_id: "evt_" + seq,
        sequence: seq,
        cursor: "cur_" + seq,
        occurred_at: time,
        data: b.type === "reaction" ? { ...b.reaction, sender: "visitor" } : v.messages.at(-1),
      });
      const ack = { message_id: id, client_message_id: b.client_message_id, accepted_at: time };
      admitted.set(b.client_message_id, { body: b, ack });
      if (b.type === "document" && b.document.filename === "frozen.pdf")
        return response(503, { code: "SERVICE_UNAVAILABLE" });
      return response(201, ack);
    }
    if (path === "/messages") return response(200, history(v));
    if (path === "/conversation")
      return response(200, {
        state: "active",
        expires_at: "2027-01-30T00:00:00Z",
        unread_count: 0,
        can_send: true,
        can_upload: uploadsEnabled,
        last_message_id: v.messages.at(-1)?.id ?? null,
        snapshot: snapshot(v),
      });
    if (path === "/unread") return response(200, { unread_count: 0, last_message_id: v.messages.at(-1)?.id ?? null });
    if (path === "/events") {
      const after = Number(url.searchParams.get("after")?.replace("cur_", "") ?? 0);
      const events = v.events.filter((e) => e.sequence > after);
      return response(200, { events, pagination: { after: events.at(-1)?.cursor ?? "cur_" + after, has_more: false } });
    }
    if (path === "/uploads" && method === "POST") {
      if (!uploadsEnabled) return response(403, { code: "UPLOADS_DISABLED" });
      const body = req.postDataJSON();
      const id = body.client_upload_id;
      v.uploads.set(id, { ...body, id, ready: false });
      if (body.filename === "disabled.pdf") uploadsEnabled = false;
      return response(201, {
        upload_id: id,
        upload_url: "https://storage.fixture/upload/" + id,
        method: "PUT",
        required_headers: { "Content-Type": body.content_type, "x-goog-content-length-range": "0," + body.size },
        expires_in: 600,
      });
    }
    if (path.startsWith("/uploads/")) {
      const id = path.split("/")[2],
        u = v.uploads.get(id);
      assert(u);
      if (method === "DELETE") {
        cancels.push(id);
        return response(200, { upload_id: id, state: "cancelled" });
      }
      if (!uploadsEnabled) return response(403, { code: "UPLOADS_DISABLED" });
      if (path.endsWith("/complete")) return response(200, { upload_id: id, state: "processing" });
      if (u.filename === "bad.pdf") return response(200, { upload_id: id, state: "rejected" });
      u.ready = true;
      return response(200, { upload_id: id, state: "ready", media_id: "media_" + id });
    }
    if (path.startsWith("/files/")) {
      const id = decodeURIComponent(path.slice(7));
      fileReads.push(id);
      const file = files.get(id);
      if (!file) return response(404, { code: "FILE_NOT_FOUND" });
      return route.fulfill({ headers: { ...cors, "content-type": file.mime }, body: file.data });
    }
    return response(400, { code: "INVALID_REQUEST" });
  });
}
const open = async (page) => {
  await page.goto("https://studio.fixture/");
  await page.getByRole("button", { name: /Open chat/ }).click();
  await page.getByRole("dialog", { name: "Acme Studio" }).waitFor();
  await page.waitForTimeout(250);
};
const send = async (page, value) => {
  await page.getByRole("textbox", { name: "Message" }).fill(value);
  await page.getByRole("button", { name: "Send message" }).click();
};
const shot = async (page, label, locator) => {
  if (locator) await locator.scrollIntoViewIfNeeded();
  await page.screenshot({ path: output + "/" + label + ".png" });
};
const rows = (page) => page.locator(".wc-body");
try {
  if (process.env.WEBCHAT_SELECTION_RACE_ONLY === "1") {
    const size = { width: 1280, height: 840 };
    const context = await browser.newContext({ viewport: size, recordVideo: { dir: output, size } });
    await install(context);
    const first = await context.newPage();
    await open(first);
    await send(first, "Show plan choices across tabs");
    const firstPrompt = first.locator('[data-message-id="msg_9bb2"]');
    await firstPrompt.getByRole("button", { name: "Pro" }).waitFor();
    const state = states.get(fixtureOwner);
    const original = state.messages.find((m) => m.id === "msg_9bb2");
    const alias = { ...structuredClone(original), id: "msg_selection_alias" };
    state.messages.push(alias);
    const sequence = ++state.sequence;
    state.events.push({
      event: "message.created",
      event_id: "evt_" + sequence,
      sequence,
      cursor: "cur_" + sequence,
      occurred_at: alias.created_at,
      data: alias,
    });
    const firstAlias = first.locator('[data-message-id="msg_selection_alias"]');
    await firstAlias.getByRole("button", { name: "Pro" }).waitFor({ timeout: 15000 });
    const second = await context.newPage();
    await open(second);
    const secondPrompt = second.locator('[data-message-id="msg_9bb2"]');
    const secondAlias = second.locator('[data-message-id="msg_selection_alias"]');
    await secondAlias.getByRole("button", { name: "Basic" }).waitFor({ timeout: 15000 });
    assert.equal(await firstAlias.getByRole("button", { name: "Pro" }).isEnabled(), true);
    assert.equal(await secondAlias.getByRole("button", { name: "Basic" }).isEnabled(), true);
    await Promise.all([
      firstAlias.getByRole("button", { name: "Pro" }).click(),
      secondPrompt.getByRole("button", { name: "Basic" }).click(),
    ]);
    const winner = original.interaction.selected_title;
    assert(["Pro", "Basic"].includes(winner));
    const loser = winner === "Pro" ? second : first;
    const winnerPage = winner === "Pro" ? first : second;
    assert.equal(sent.filter((m) => m.type === "interactive").length, 2);
    const winningLabel = "Selected: " + winner;
    await loser.getByText(/This option is no longer available/).waitFor();
    for (const page of [first, second]) {
      for (const id of ["msg_9bb2", "msg_selection_alias"]) {
        const row = page.locator('[data-message-id="' + id + '"]');
        await row.getByText(winningLabel, { exact: true }).waitFor({ timeout: 15000 });
        assert.equal(await row.getByRole("button", { name: winner }).getAttribute("aria-pressed"), "true");
        assert.equal(await row.getByRole("button", { name: winner }).isDisabled(), true);
      }
    }
    await shot(loser, "w3-selection-losing-tab", loser.locator('[data-message-id="msg_9bb2"]'));
    await shot(loser, "w3-selection-losing-alias", loser.locator('[data-message-id="msg_selection_alias"]'));
    await shot(winnerPage, "w3-selection-winning-tab", winnerPage.locator('[data-message-id="msg_selection_alias"]'));
    const losingVideo = loser.video();
    const winningVideo = winnerPage.video();
    await context.close();
    console.log(
      "two-tab selection",
      winner,
      "loser",
      await losingVideo.path(),
      "winner",
      await winningVideo.path(),
      "passed",
    );
  } else if (process.env.WEBCHAT_CAPABILITY_ONLY === "1") {
    const size = { width: 1280, height: 840 };
    const context = await browser.newContext({ viewport: size, recordVideo: { dir: output, size } });
    await install(context);
    const page = await context.newPage();
    await open(page);
    await page.evaluate(() => (document.title = "😀".repeat(300)));
    await send(page, "Text still works with a long page title");
    const original = page.locator('[data-message-id="msg_9bb2"]');
    await original.getByRole("button", { name: "Pro" }).waitFor();
    assert.equal(Array.from(firstSubmission.context.page_title).length, 256);
    const state = states.get(fixtureOwner);
    const old = state.messages.find((m) => m.id === "msg_9bb2");
    const alias = { ...structuredClone(old), id: "msg_repeated_alias" };
    const repeated = {
      ...structuredClone(old),
      id: "msg_new_prompt",
      interaction: { ...old.interaction, interaction_id: "int_new" },
    };
    repeated.interactive.body.text = "New plan choices";
    repeated.interactive.action.buttons[0].reply.title = "Latest Pro";
    old.interaction.state = "obsolete";
    alias.interaction.state = "obsolete";
    for (const m of [alias, repeated]) {
      state.messages.push(m);
      const sequence = ++state.sequence;
      state.events.push({
        event: "message.created",
        event_id: "evt_" + sequence,
        sequence,
        cursor: "cur_" + sequence,
        occurred_at: m.created_at,
        data: m,
      });
    }
    const latest = page.locator('[data-message-id="msg_new_prompt"]');
    const repeatedAlias = page.locator('[data-message-id="msg_repeated_alias"]');
    await latest.getByRole("button", { name: "Latest Pro" }).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => {
      const root = document.querySelector("[data-easysocial-webchat]")?.shadowRoot;
      return (
        root?.querySelector('[data-message-id="msg_9bb2"] .wc-choice')?.disabled &&
        root?.querySelector('[data-message-id="msg_repeated_alias"] .wc-choice')?.disabled &&
        !root?.querySelector('[data-message-id="msg_new_prompt"] .wc-choice')?.disabled
      );
    });
    await shot(page, "w3-obsolete-alias", repeatedAlias);
    await shot(page, "w3-latest-prompt", latest);
    // The API's routing invalidation can change only the existing snapshot, at the same cursor.
    repeated.interaction.state = "obsolete";
    await latest.getByText("These options are no longer available.").waitFor({ timeout: 15000 });
    assert(await latest.getByRole("button", { name: "Latest Pro" }).isDisabled());
    await shot(page, "w3-routing-invalidated", latest);
    // Paid work is unavailable, but the free feedback and reaction remain independent.
    permissions = { can_start: false, can_send: false, can_react: true, can_submit_csat: true };
    await page.locator(".wc-dismiss").click();
    await page.getByRole("button", { name: /Open chat/ }).click();
    const csat = page.locator('[data-message-id="msg_ab02"]');
    await page.waitForFunction(() => {
      const root = document.querySelector("[data-easysocial-webchat]")?.shadowRoot;
      return (
        root?.querySelector('button[aria-label="Send message"]')?.disabled &&
        !root?.querySelector('[data-message-id="msg_ab02"] .wc-choice')?.disabled
      );
    });
    assert.equal(await page.getByRole("button", { name: "Share location" }).isVisible(), false);
    await shot(page, "w3-free-csat-funded-off", csat);
    await csat.getByRole("button", { name: "Excellent" }).click();
    await csat.getByText("Selected: Excellent").waitFor();
    assert(sent.some((m) => m.interactive?.type === "csat_reply"));
    permissions = { can_start: false, can_send: false, can_react: false, can_submit_csat: false };
    await page.locator(".wc-dismiss").click();
    await page.getByRole("button", { name: /Open chat/ }).click();
    await page.waitForFunction(
      () =>
        !document
          .querySelector("[data-easysocial-webchat]")
          ?.shadowRoot?.querySelector('[data-message-id="msg_8f31"] details'),
    );
    assert(await csat.getByRole("button", { name: "Excellent" }).isDisabled());
    assert(await latest.getByRole("button", { name: "Latest Pro" }).isDisabled());
    await shot(page, "w3-blocked-history", csat);
    const video = page.video();
    await context.close();
    console.log("capability journey", await video.path(), "passed");
  } else if (process.env.WEBCHAT_WELCOME_ONLY === "light") {
    settings.appearance.name = "Ivory Atelier";
    settings.appearance.primary_color = "#ffffff";
    settings.appearance.business_bubble_color = "#777777";
    settings.appearance.visitor_bubble_color = "#f4efe5";
    settings.welcome.message = "Tell us what you are looking for and we can begin.";
    const size = { width: 1280, height: 840 };
    const context = await browser.newContext({ viewport: size, recordVideo: { dir: output, size } });
    await install(context);
    const page = await context.newPage();
    await page.goto("https://studio.fixture/");
    await page.getByRole("button", { name: /Open chat/ }).click();
    await page.getByRole("dialog", { name: "Ivory Atelier" }).waitFor();
    await page.waitForTimeout(250);
    await shot(page, "w3-light-brand");
    await page.getByRole("button", { name: "Explore services" }).click();
    await page.getByLabel("Sent", { exact: true }).waitFor();
    await page.waitForTimeout(350);
    await shot(page, "w3-light-brand-conversation");
    const vv = page.video();
    await context.close();
    console.log("light", await vv.path());
  } else {
    const viewport = { width: 1280, height: 840 };
    const context = await browser.newContext({
      viewport,
      permissions: ["geolocation", "microphone"],
      geolocation: { latitude: 28.61, longitude: 77.23 },
      recordVideo: { dir: output, size: viewport },
    });
    await install(context);
    const page = await context.newPage();
    await open(page);
    assert.equal(await page.getByLabel("Add attachment or location").isVisible(), false);
    await shot(page, "w3-welcome");
    await send(page, "Please show me the details");
    await page.getByLabel("Sent", { exact: true }).waitFor({ timeout: 15000 });
    const image = page.getByRole("button", { name: "Open image preview" });
    await image.waitFor();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[data-easysocial-webchat]")].some(
        (h) => h.shadowRoot?.querySelector(".wc-media-preview img")?.naturalWidth > 0,
      ),
    );
    await shot(page, "w3-image-card", image);
    await image.click();
    await page.getByRole("dialog", { name: "Image preview" }).waitFor();
    await shot(page, "w3-full-image");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    const doc = page.getByRole("button", { name: /Download brief.pdf/ });
    if (await doc.count()) await shot(page, "w3-document", doc);
    const media = page.locator('[data-message-id="msg_video"]');
    await media.scrollIntoViewIfNeeded();
    assert(await media.locator("video").count());
    assert(!fileReads.includes("video_fixture") && !fileReads.includes("audio_fixture"));
    await shot(page, "w3-video-lazy", media);
    await media.getByRole("button", { name: "Play video" }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[data-easysocial-webchat]")].some((h) =>
        h.shadowRoot?.querySelector('[data-message-id="msg_video"] video')?.getAttribute("src")?.startsWith("blob:"),
      ),
    );
    await shot(page, "w3-video", media);
    const audio = page.locator('[data-message-id="msg_audio"]');
    await audio.getByRole("button", { name: "Play voice note" }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[data-easysocial-webchat]")].some((h) =>
        h.shadowRoot?.querySelector('[data-message-id="msg_audio"] audio')?.getAttribute("src")?.startsWith("blob:"),
      ),
    );
    assert.equal(await media.locator("video").getAttribute("src"), null);
    await shot(page, "w3-audio", audio);
    assert(fileReads.includes("video_fixture") && fileReads.includes("audio_fixture"));
    const unsafe = page.locator('[data-message-id="msg_unsafe"]');
    assert.equal(await unsafe.locator("script").count(), 0);
    assert.equal(await unsafe.locator('a[href^="javascript:"]').count(), 0);
    assert.equal(await page.getByRole("link", { name: "Do not open" }).count(), 0);
    const button = page.getByRole("button", { name: "Pro", exact: true });
    await button.scrollIntoViewIfNeeded();
    await shot(page, "w3-choice", button);
    await button.click();
    await page.getByText("Selected: Pro", { exact: true }).waitFor();
    assert(await page.getByRole("button", { name: "Basic", exact: true }).isDisabled());
    await shot(page, "w3-choice-selected", page.getByText("Selected: Pro", { exact: true }));
    const list = page.locator('[data-message-id="msg_7ce2"]');
    await list.getByText("Choose", { exact: true }).click();
    await list.getByRole("button", { name: /Sales/ }).click();
    await list.getByText("Selected: Sales").waitFor();
    const date = page.locator('[data-message-id="msg_83df"]');
    assert.equal(await date.getByRole("button", { name: /Thursday/ }).count(), 1);
    await shot(page, "w3-calendar-offer", date);
    await date.getByRole("button", { name: /Thursday/ }).click();
    await date.getByText(/Selected:/).waitFor();
    await shot(page, "w3-date", date);
    const csat = page.locator('[data-message-id="msg_ab02"]');
    await csat.getByRole("button", { name: "Excellent" }).click();
    await csat.getByText("Selected: Excellent").waitFor();
    await shot(page, "w3-csat", csat);
    await unsafe.locator("summary").click();
    await unsafe.getByRole("button", { name: "React 👍" }).click();
    await unsafe.getByLabel("Reactions").waitFor();
    await shot(page, "w3-reaction", unsafe);
    await page.getByRole("button", { name: /Download Revoked document/ }).click();
    await page.getByText("This attachment is no longer available.", { exact: true }).first().waitFor();
    await shot(page, "w3-revoked", page.getByText("Revoked document.pdf", { exact: true }));
    await page
      .getByLabel("Choose files")
      .setInputFiles({ name: "remove-me.pdf", mimeType: "application/pdf", buffer: Buffer.from("synthetic") });
    await page.getByRole("button", { name: "Remove file" }).click();
    assert.equal(transfers.length, 0);
    await page.getByLabel("Choose files").setInputFiles(
      ["a.pdf", "b.pdf", "bad.pdf", "d.pdf", "e.pdf"].map((name) => ({
        name,
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF synthetic " + name),
      })),
    );
    await page.getByRole("button", { name: "Send files" }).waitFor();
    await shot(page, "w3-upload-selection");
    await page.getByRole("button", { name: "Send files" }).click();
    await page
      .getByText("This file could not be verified. Use another approved file.", { exact: true })
      .waitFor({ timeout: 20000 });
    for (let i = 0; i < 100 && sent.filter((m) => m.type === "document").length < 4; i++)
      await page.waitForTimeout(100);
    assert.equal(sent.filter((m) => m.type === "document").length, 4);
    assert(maxActive <= 2);
    assert.equal(transfers.length, 5);
    await shot(page, "w3-upload-rejected");
    await page
      .locator(".wc-file-row")
      .filter({ hasText: "bad.pdf" })
      .getByRole("button", { name: "Remove file" })
      .click();
    await page.getByLabel("Add attachment or location").click();
    await page.getByRole("button", { name: "Share location" }).click();
    await page.getByText("Share this location?", { exact: true }).waitFor();
    await shot(page, "w3-location-preview");
    assert(await page.getByRole("img", { name: /Regional map/ }).count());
    await page.getByRole("button", { name: "Send location" }).click();
    await rows(page).getByText("Shared location", { exact: true }).waitFor();
    assert(sent.some((m) => m.type === "location"));
    await page
      .getByLabel("Choose files")
      .setInputFiles({ name: "hold-other.pdf", mimeType: "application/pdf", buffer: Buffer.from("do not submit") });
    await page.getByLabel("Caption for hold-other.pdf").fill("Unsent file");
    await page.getByLabel("Add attachment or location").click();
    await page.getByRole("button", { name: "Record voice note" }).click();
    await page.waitForTimeout(1200);
    await page.getByRole("button", { name: "Stop recording" }).click();
    await page.getByRole("button", { name: "Send voice note" }).waitFor({ timeout: 12000 });
    await shot(page, "w3-voice-preview");
    await page.getByRole("button", { name: "Send voice note" }).click();
    for (let i = 0; i < 100 && !sent.some((m) => m.type === "audio"); i++) await page.waitForTimeout(100);
    assert(sent.some((m) => m.type === "audio" && m.audio.voice));
    assert.equal(sent.filter((m) => m.type === "document").length, 4);
    assert(await page.getByLabel("Caption for hold-other.pdf").isEditable());
    await shot(page, "w3-voice-only-other-selected");
    await page
      .getByLabel("Choose files")
      .setInputFiles({ name: "frozen.pdf", mimeType: "application/pdf", buffer: Buffer.from("synthetic") });
    const frozenRow = page.locator(".wc-file-row").filter({ hasText: "frozen.pdf" });
    await page.getByLabel("Caption for frozen.pdf").fill("Original caption");
    await frozenRow.getByRole("button", { name: "Send file", exact: true }).click();
    const held = page.getByLabel("Caption for hold-other.pdf");
    await held.focus();
    await held.fill("Edited during upload");
    await page.waitForTimeout(250);
    assert(await held.evaluate((node) => node.getRootNode().activeElement === node));
    assert.equal(await held.inputValue(), "Edited during upload");
    assert.equal(await page.getByLabel("Caption for frozen.pdf").getAttribute("readonly"), "");
    await shot(page, "w3-caption-frozen-focus");
    for (
      let i = 0;
      i < 100 && sent.filter((m) => m.type === "document" && m.document.filename === "frozen.pdf").length < 2;
      i++
    )
      await page.waitForTimeout(100);
    const attempts = sent.filter((m) => m.type === "document" && m.document.filename === "frozen.pdf");
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    await frozenRow.waitFor({ state: "detached" });
    await page
      .locator(".wc-file-row")
      .filter({ hasText: "hold-other.pdf" })
      .getByRole("button", { name: "Remove file" })
      .click();
    await page
      .getByLabel("Choose files")
      .setInputFiles({ name: "disabled.pdf", mimeType: "application/pdf", buffer: Buffer.from("synthetic") });
    await page.getByRole("button", { name: "Send files" }).click();
    await page.getByText(/File sharing is temporarily unavailable/).waitFor({ timeout: 10000 });
    assert.equal(sent.filter((m) => m.type === "document").length, 6);
    await send(page, "Text stays available");
    await page.getByText("Text stays available", { exact: true }).waitFor();
    await shot(page, "w3-media-disabled");
    assert.equal(states.get(fixtureOwner).uploads.size >= 6, true);
    const video = page.video();
    await context.close();
    console.log("desktop", await video.path());
    uploadsEnabled = true;
    const size = { width: 390, height: 844 };
    const mobile = await browser.newContext({ viewport: size, recordVideo: { dir: output, size } });
    await install(mobile, { denyVoice: true, delayLocation: true });
    const phone = await mobile.newPage();
    await open(phone);
    assert.equal(await phone.getByRole("button", { name: "Minimize chat" }).count(), 1);
    assert.equal(await phone.locator(".wc-launch").isVisible(), false);
    await shot(phone, "w3-mobile-welcome");
    await phone.getByRole("textbox", { name: "Message" }).focus();
    await phone.setViewportSize({ width: 390, height: 510 });
    await shot(phone, "w3-mobile-keyboard");
    assert(await phone.getByRole("button", { name: "Send message" }).isVisible());
    await phone.setViewportSize(size);
    const readsBefore = fileReads.filter((id) => ["video_fixture", "audio_fixture"].includes(id)).length;
    await send(phone, "Mobile visitor");
    await phone.getByLabel("Sent", { exact: true }).waitFor();
    assert.equal(fileReads.filter((id) => ["video_fixture", "audio_fixture"].includes(id)).length, readsBefore);
    await phone.getByLabel("Add attachment or location").click();
    await phone.getByRole("button", { name: "Share location" }).click();
    await phone.getByText("Finding location…").waitFor();
    await phone.getByRole("button", { name: "Minimize chat" }).click();
    await phone.getByRole("button", { name: /Open chat/ }).click();
    await phone.evaluate(() => window.__delayedLocation());
    assert.equal(await phone.getByText("Share this location?", { exact: true }).count(), 0);
    const lazy = phone.locator('[data-message-id="msg_video"]');
    await lazy.getByRole("button", { name: "Play video" }).click();
    await phone.waitForFunction(() =>
      document
        .querySelector("[data-easysocial-webchat]")
        ?.shadowRoot?.querySelector('[data-message-id="msg_video"] video')
        ?.getAttribute("src")
        ?.startsWith("blob:"),
    );
    await phone.getByRole("button", { name: "Minimize chat" }).click();
    assert.equal(await lazy.locator("video").getAttribute("src"), null);
    await phone.getByRole("button", { name: /Open chat/ }).click();
    await shot(phone, "w3-mobile-media-released", lazy);

    await phone.getByLabel("Add attachment or location").click();
    await phone.getByRole("button", { name: "Record voice note" }).click();
    await phone.getByText(/Microphone access was denied/).waitFor();
    await shot(phone, "w3-mobile-denied");
    await phone.locator('[data-message-id="msg_9bb2"]').scrollIntoViewIfNeeded();
    await shot(phone, "w3-mobile-choices");
    await phone.getByRole("button", { name: "Minimize chat" }).click();
    assert(await phone.getByRole("button", { name: /Open chat/ }).isVisible());
    assert(await phone.locator(".wc-launch").evaluate((node) => node.getRootNode().activeElement === node));
    const mvideo = phone.video();
    await mobile.close();
    console.log("mobile", await mvideo.path());
    console.log(
      "W3 media, interactions, verified upload, private reads, voice and location fixture checks passed",
      sent.length,
      transfers.length,
      maxActive,
      cancels.length,
    );
  }
} finally {
  await browser.close();
}
