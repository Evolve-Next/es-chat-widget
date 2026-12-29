/** Local fixture-only browser evidence. Never contacts a live API or customer site. */
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

const output = process.env.WEBCHAT_EVIDENCE_DIR ?? "/tmp/webchat-evidence";
mkdirSync(output, { recursive: true });
const binary = process.env.WEBCHAT_CHROMIUM;
const args = JSON.parse(process.env.WEBCHAT_CHROMIUM_ARGS ?? '["--no-sandbox","--disable-dev-shm-usage"]');
const browser = await chromium.launch({ headless: true, executablePath: binary, args });
const settings = {
  enabled: true,
  appearance: { name: "Acme Support", avatar_url: null, primary_color: "#2563EB", position: "right" },
  welcome: {
    message: "Hello! How can we help you? <script>not markup</script>",
    starters: ["View pricing", "Book a demo", "Talk to sales", "Get support"],
  },
  features: { file_uploads: false, voice_notes: false, location: false },
  whatsapp: { enabled: true, url: "https://wa.me/919876543210" },
  branding: { name: "EasySocial" },
  privacy_url: "https://fixture.test/privacy",
  unavailable_message: "We're currently unavailable.",
};
const fixture = async ({ host, label, viewport, rtl = false, deny = false, outage = false }) => {
  const context = await browser.newContext({ viewport, recordVideo: { dir: output, size: viewport } });
  const requests = [];
  const debug = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    debug.push(route.request().method() + " " + url.href);
    if (url.origin === "https://fixture.test" && url.pathname === "/") {
      const html =
        '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{background:#e8ecf5;font:18px system-ui;padding:2rem;}button,textarea,.wc-panel{background:red!important;color:lime!important;}</style></head><body><h1>Acme website</h1><p>Customer support, without leaving the site.</p><script src="https://' +
        host +
        '/webchat/v1/chat.js" data-widget-key="wc_fixture" async></script></body></html>';
      return route.fulfill({ contentType: "text/html", body: html });
    }
    if (url.hostname === host && url.pathname.startsWith("/webchat/v1/")) {
      const filename = url.pathname.split("/").at(-1);
      if (["chat.js", "chat-app.js"].includes(filename)) {
        requests.push(filename);
        return route.fulfill({
          contentType: "application/javascript",
          headers: { "access-control-allow-origin": "*" },
          body: readFileSync(new URL("../dist-webchat/webchat/v1/" + filename, import.meta.url)),
        });
      }
    }
    if (url.hostname === "api.easysocial.in" && url.pathname === "/api/v1/webchat/availability") {
      const headers = {
        "access-control-allow-origin": "https://fixture.test",
        "access-control-allow-methods": "GET",
        "access-control-allow-headers": "X-Widget-Key",
      };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      return route.fulfill({
        headers,
        json: {
          status: 200,
          success: true,
          message: "success",
          payload: {
            available: false,
            can_start: false,
            can_send: false,
            can_upload: false,
            can_react: false,
            can_submit_csat: false,
            retry_after: null,
          },
        },
      });
    }
    if (url.hostname === "api.easysocial.in" && url.pathname === "/api/v1/webchat/settings") {
      if (route.request().method() === "OPTIONS")
        return route.fulfill({
          status: 204,
          headers: {
            "access-control-allow-origin": "https://fixture.test",
            "access-control-allow-methods": "GET",
            "access-control-allow-headers": "X-Widget-Key",
          },
        });
      requests.push("settings");
      assert.equal(route.request().headers()["x-widget-key"], "wc_fixture");
      const payload = structuredClone(settings);
      if (rtl) {
        payload.welcome.message = "مرحبًا! كيف يمكننا مساعدتك؟";
        payload.branding.name = "Example Partner";
        payload.appearance.position = "left";
        payload.appearance.primary_color = "#ffffff";
        payload.appearance.business_bubble_color = "#777777";
      }
      return route.fulfill({
        status: deny ? 403 : outage ? 503 : 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "https://fixture.test" },
        json: outage
          ? { status: 503, success: false, message: "Unavailable", payload: { code: "SERVICE_UNAVAILABLE" } }
          : deny
            ? { status: 403, success: false, message: "Denied", payload: { code: "ORIGIN_NOT_ALLOWED" } }
            : { status: 200, success: true, message: "success", payload },
      });
    }
    return route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => {
    debug.push("console " + m.type() + ": " + m.text());
  });
  page.on("requestfailed", (r) => debug.push("failed " + r.url() + ": " + r.failure()?.errorText));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("https://fixture.test/");
  if (deny || outage) {
    await page.waitForTimeout(outage ? 3500 : 700);
    assert.equal(await page.locator("[data-easysocial-webchat]").count(), 0);
    assert.equal(requests.filter((r) => r === "settings").length, outage ? 3 : 1);
    await context.close();
    return;
  }
  const launch = page.getByRole("button", { name: "Open chat" });
  try {
    await launch.waitFor({ timeout: 8000 });
  } catch (e) {
    console.error(
      "Browser fixture failed",
      debug,
      errors,
      await page.content(),
      await page.evaluate(() => ({
        secure: isSecureContext,
        timeout: typeof AbortSignal.timeout,
        fetch: typeof fetch,
        base: document.baseURI,
        script: document.querySelector("script")?.dataset.widgetKey,
      })),
    );
    throw e;
  }
  assert.equal(requests.includes("chat-app.js"), false);
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [
    0,
    0,
    "",
  ]);
  await page.screenshot({ path: output + "/" + label + "-closed.png" });
  await launch.click();
  const dialog = page.getByRole("dialog", { name: "Acme Support" });
  await dialog.waitFor();
  assert(requests.includes("chat-app.js"));
  assert.equal(await dialog.getByRole("button", { name: "View pricing" }).count(), 1);
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [
    0,
    0,
    "",
  ]);
  assert.equal(
    await dialog.getByRole("button", { name: "View pricing" }).evaluate((e) => getComputedStyle(e).backgroundColor),
    "rgb(255, 255, 255)",
  );
  assert((await dialog.ariaSnapshot()).includes('textbox "Message"'));
  if (rtl) {
    assert.equal(await dialog.locator(".wc-bubble").getAttribute("dir"), "auto");
    assert.equal(
      await dialog.locator(".wc-bubble").evaluate((e) => getComputedStyle(e).backgroundColor),
      "rgb(119, 119, 119)",
    );
    assert.equal(
      await dialog.getByRole("button", { name: "View pricing" }).evaluate((e) => getComputedStyle(e).color),
      "rgb(0, 0, 0)",
    );
  }
  await page.screenshot({ path: output + "/" + label + "-open.png" });
  await dialog.getByRole("button", { name: "View pricing" }).click();
  await dialog.getByRole("link", { name: "Continue on WhatsApp" }).waitFor();
  await page.screenshot({ path: output + "/" + label + "-unavailable.png" });
  await page.keyboard.press("Escape");
  await launch.waitFor();
  assert.equal(await dialog.isVisible(), false);
  assert.deepEqual(errors, []);
  const video = page.video();
  await context.close();
  const path = await video.path();
  console.log(label, "screenshots and video", path);
};
try {
  await fixture({ host: "cdn.easysocial.in", label: "desktop", viewport: { width: 1280, height: 800 } });
  await fixture({ host: "cdn.msgmaker.in", label: "mobile-rtl", viewport: { width: 390, height: 844 }, rtl: true });
  await fixture({ host: "cdn.easysocial.in", label: "denied", viewport: { width: 640, height: 480 }, deny: true });
  await fixture({ host: "cdn.easysocial.in", label: "outage", viewport: { width: 640, height: 480 }, outage: true });
  console.log("Fixture browser evidence:", readdirSync(output).join(", "));
} finally {
  await browser.close();
}
