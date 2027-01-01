/**
 * Files and voice notes with a real browser behind them: the transfer with its progress, the recorder, and `blob:`
 * addresses. The API and the storage are the ones in memory. transfer.spec.ts looks at the bytes on a real server.
 */
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Rolldown } from "vite";
import { build } from "vite";

import { FakeApi } from "../webchat/fake-api.ts";

const SITE = "https://example.com";
const STORAGE = "https://storage.example.com";
const entry = fileURLToPath(new URL("media.page.ts", import.meta.url));
/** One red pixel. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
).toString("latin1");

test.use({
  // A microphone that beeps, and a Visitor who always allows it
  launchOptions: async ({ browserName }, use) =>
    use(
      browserName === "chromium"
        ? { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }
        : browserName === "firefox"
          ? { firefoxUserPrefs: { "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true } }
          : {},
    ),
});

let script: string;
test.beforeAll(async () => {
  const result = await build({
    configFile: false,
    logLevel: "error",
    publicDir: false,
    build: { write: false, lib: { entry, formats: ["es"], fileName: "media" } },
  });
  script = ([result].flat() as Rolldown.RolldownOutput[])[0]!.output[0].code;
});

/** Opens the page with a conversation that has started. */
const start = async (page: Page, headers: Record<string, string> = {}) => {
  const api = new FakeApi({ now: Date.now });
  api.files.scanMs = 100;
  const puts: { headers: Record<string, string>; body: Buffer }[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    // Playwright WebKit offers these too, although nothing goes over the network
    if (url.protocol === "blob:") return route.fallback();
    if (url.href === `${SITE}/media.js`) return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.origin === SITE) {
      const body = '<!doctype html><title>Acme Store</title><script type="module" src="/media.js"></script>';
      return route.fulfill({ headers: { "content-type": "text/html", ...headers }, body });
    }
    const cors = {
      "access-control-allow-origin": SITE,
      "access-control-allow-headers": "Authorization, X-Widget-Key, Content-Type, x-goog-content-length-range",
      "access-control-allow-methods": "GET, POST, PUT, DELETE",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const all = await request.allHeaders();
    if (url.origin === STORAGE) {
      const upload = api.files.uploads.find((candidate) => candidate.url === url.href);
      const body = request.postDataBuffer() ?? Buffer.alloc(0);
      puts.push({ headers: all, body });
      const status = api.files.put(url.href, upload?.headers ?? {}, body.length);
      return route.fulfill({ status, headers: cors });
    }
    if (!url.pathname.startsWith("/api/v1/webchat/")) return route.abort();
    const names = ["authorization", "x-widget-key", "content-type"].filter((name) => all[name]);
    const answer = api.handle({
      method: request.method(),
      path: url.pathname + url.search,
      headers: Object.fromEntries(names.map((name) => [name, all[name]!])),
      origin: SITE,
      ...(request.postData() ? { body: request.postDataJSON() as unknown } : {}),
    });
    const { status, body, file } = answer;
    if (file) {
      return route.fulfill({
        headers: { ...cors, "content-type": file.type },
        body: Buffer.from(file.content, "latin1"),
      });
    }
    return route.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${SITE}/shop`);
  await page.waitForFunction(() => Boolean(window.media));
  await page.evaluate(() => {
    window.chat.open();
    window.chat.send("Hello");
  });
  await expect.poll(() => page.evaluate(() => window.media.uploads.getState().isAllowed)).toBe(true);
  return {
    api,
    puts,
    finish() {
      expect(errors).toEqual([]);
      expect(api.violations).toEqual([]);
    },
  };
};

const received = (api: FakeApi, type: string) => api.lead.messages.filter((message) => message.type === type);

test("a file goes straight to the storage, with its progress and only the headers of the grant", async ({ page }) => {
  const { api, puts, finish } = await start(page);
  const seen = await page.evaluate(async () => {
    const progress: number[] = [];
    window.media.uploads.subscribe(({ items }) => progress.push(...items.map((item) => item.progress)));
    // The type of its own must not become a header
    const file = new File([new Uint8Array(3_000_000)], "brief.PDF", { type: "application/x-pdf" });
    window.media.uploads.add([{ file, caption: "Project brief" }]);
    while (window.media.uploads.getState().items.some(({ state }) => state !== "failed")) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return progress;
  });
  await expect.poll(() => received(api, "document")).toHaveLength(1);
  expect(received(api, "document")[0]).toMatchObject({ document: { filename: "brief.PDF", caption: "Project brief" } });
  expect(seen.at(-1)).toBe(1);
  expect(puts).toHaveLength(1);
  const [put] = puts;
  expect(put!.headers).toMatchObject({
    "content-type": "application/pdf",
    "x-goog-content-length-range": "0,3000000",
  });
  for (const name of ["authorization", "x-widget-key", "cookie"]) expect(put!.headers).not.toHaveProperty(name);
  finish();
});

test("a picture shows from a blob: address, and a page never runs", async ({ page }) => {
  const { api, finish } = await start(page);
  const picture = api.files.give(api.lead, "image/png", PNG);
  const danger = api.files.give(api.lead, "text/html", "<script>window.top.hacked = true</script>");
  const result = await page.evaluate(
    async ([pictureId, dangerId]) => {
      const load = (id: string) =>
        new Promise<{ url: string; inline: string | null; close: () => void }>((resolve) => {
          const close = window.media.files.view({ id, available: true }, (view) => {
            if (view.state === "ready") setTimeout(() => resolve({ url: view.url, inline: view.inline, close }));
          });
        });
      const shown = await load(pictureId!);
      const image = new Image();
      image.src = shown.url;
      await image.decode();
      const page = await load(dangerId!);
      const content = await (await fetch(page.url)).blob();
      shown.close();
      const isGone = await fetch(shown.url).then(
        () => false,
        () => true,
      );
      return { width: image.naturalWidth, inline: [shown.inline, page.inline], type: content.type, isGone };
    },
    [picture, danger],
  );
  expect(result).toEqual({ width: 1, inline: ["image", null], type: "application/octet-stream", isGone: true });
  finish();
});

test("a voice note is recorded, played back and sent, and the microphone is given back", async ({
  page,
  browserName,
}) => {
  test.skip(browserName === "webkit", "Playwright WebKit on Linux has no microphone to offer");
  const { api, puts, finish } = await start(page);
  const phase = () => page.evaluate(() => window.media.voice.getState().phase);
  expect(await page.evaluate(() => window.tracks.length)).toBe(0);
  await page.evaluate(() => window.media.voice.start());
  await expect.poll(phase).toBe("recording");
  await page.waitForTimeout(2500);
  await page.evaluate(() => window.media.voice.stop());
  await expect.poll(phase).toBe("preview");
  expect(await page.evaluate(() => window.tracks.map(({ readyState }) => readyState))).toEqual(["ended"]);

  const preview = await page.evaluate(async () => {
    const state = window.media.voice.getState();
    if (state.phase !== "preview") throw new Error(state.phase);
    const audio = new Audio(state.url);
    await new Promise((resolve, reject) => {
      audio.oncanplay = resolve;
      audio.onerror = () => reject(new Error(audio.error?.message));
    });
    return state.durationMs;
  });
  expect(preview).toBeGreaterThan(2000);
  await page.evaluate(() => window.media.voice.send());
  await expect.poll(() => received(api, "audio")).toHaveLength(1);
  expect(received(api, "audio")[0]).toMatchObject({ audio: { voice: true } });
  expect(puts[0]!.body.length).toBeGreaterThan(1000);
  expect(puts[0]!.headers["content-type"]).toMatch(/^audio\/(webm|mp4|ogg)$/);
  finish();
});

test("a blocked microphone is told apart from a missing recorder", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium knows this header");
  const { finish } = await start(page, { "permissions-policy": "microphone=()" });
  await page.evaluate(() => window.media.voice.start());
  await expect
    .poll(() => page.evaluate(() => window.media.voice.getState()))
    .toEqual({ phase: "refused", reason: "denied" });
  await page.evaluate(() => {
    window.media.voice.discard();
    Object.defineProperty(window, "MediaRecorder", { value: undefined });
    window.media.voice.start();
  });
  expect(await page.evaluate(() => window.media.voice.getState())).toEqual({ phase: "refused", reason: "unsupported" });
  finish();
});
