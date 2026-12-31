/** What evidence.ts records of files, voice notes, inline choices, dates, locations and reactions. */
import type { BrowserContextOptions, Locator, Page } from "@playwright/test";

import type { Chat, PageOptions, Visit } from "./harness.ts";
import { startChat } from "./harness.ts";
import { give, giveSound, giveVideo, LINK, pdf, PLACE, PROMPTS, upload } from "./samples.ts";

export interface Scene {
  context?: BrowserContextOptions;
  page?: PageOptions;
  act: (parts: Chat, page: Page, visited: Visit) => Promise<unknown>;
}

const HERE: BrowserContextOptions = {
  geolocation: { latitude: 28.6129, longitude: 77.2295 },
  permissions: ["geolocation"],
};
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const LAMP = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" width="640" height="480">
  <defs><radialGradient id="g"><stop offset="0" stop-color="#fff7d6"/><stop offset="1" stop-color="#fff7d600"/></radialGradient></defs>
  <rect width="640" height="480" fill="#9a6b4f"/><rect y="350" width="640" height="130" fill="#5b3a29"/>
  <circle cx="320" cy="210" r="230" fill="url(#g)"/><path d="M250 110h140l50 140H200Z" fill="#f2b84b"/>
  <rect x="311" y="250" width="18" height="110" fill="#2f2f33"/><ellipse cx="320" cy="368" rx="80" ry="16" fill="#2f2f33"/></svg>`;
let lamp: Promise<Buffer> | undefined;
/** A photo of a lamp, rendered once per run. */
export const drawLamp = (page: Page) =>
  (lamp ??= (async () => {
    const context = await page
      .context()
      .browser()!
      .newContext({ viewport: { width: 640, height: 480 } });
    const canvas = await context.newPage();
    await canvas.setContent(`<style>body{margin:0}</style>${LAMP}`);
    const picture = await canvas.screenshot({ type: "jpeg", quality: 85 });
    await context.close();
    return picture;
  })());

const slowTransfers = (page: Page) =>
  page.evaluate(() => {
    const { send } = XMLHttpRequest.prototype;
    XMLHttpRequest.prototype.send = function (body) {
      const total = (body as Blob | null)?.size ?? 0;
      let step = 0;
      const timer = setInterval(() => {
        this.upload.dispatchEvent(new ProgressEvent("progress", { loaded: (total * ++step) / 20, total }));
        if (step < 20) return;
        clearInterval(timer);
        send.call(this, body);
      }, 130);
    };
  });

const begin = async (page: Page, { network }: Visit) => {
  const parts = await startChat(page, network);
  await parts.menuButton.waitFor();
  return { ...parts, api: network.api };
};
const lampPhoto = async (page: Page, visited: Visit, more: Record<string, unknown> = {}) => {
  const picture = await drawLamp(page);
  const { api } = visited.network;
  const fields = {
    preview_id: give(api, "image/jpeg", picture).id,
    filename: "lamp.jpg",
    width: 640,
    height: 480,
    caption: "The *oak* lamp",
    ...more,
  };
  return { type: "image", image: give(api, "image/jpeg", picture, fields) };
};
const brief = (visited: Visit) => ({
  type: "document",
  document: give(visited.network.api, "application/pdf", "%PDF-1.4", {
    filename: "Price list 2027.pdf",
    size: 245_760,
    caption: "All prices with tax",
  }),
});
const drawn = (host: Locator) => host.locator(".picture-open img").last().waitFor();
const pickFiles = async (page: Page, { host }: Chat) => {
  const picture = await drawLamp(page);
  await host
    .locator("input[type=file]")
    .setInputFiles([
      upload("hallway.jpg", "image/jpeg", picture),
      upload("Floor plan.pdf", "application/pdf", "%PDF-1.4"),
      upload("page.html", "text/html", "<p>x</p>"),
    ]);
  await host.locator(".tray img").last().waitFor();
};

const received =
  (make: (page: Page, visited: Visit) => unknown[] | Promise<unknown[]>): Scene["act"] =>
  async (_, page, visited) => {
    const { api, host } = await begin(page, visited);
    for (const content of await make(page, visited)) api.say(api.lead, content as Record<string, unknown>);
    await pause(500);
    if (await host.locator(".picture-open").count()) await drawn(host);
  };

/** Extra states (files, choices, calendar, reactions, tray, recorder, location) for desktop/phone × light/dark. */
export const extraStates: Record<string, Scene> = {
  "received-files": {
    act: received(async (page, visited) => [
      await lampPhoto(page, visited),
      brief(visited),
      giveSound(visited.network.api, { voice: true }),
    ]),
  },
  "photo-viewer": {
    act: async (parts, page, visited) => {
      await received(async () => [await lampPhoto(page, visited)])(parts, page, visited);
      await parts.received.getByRole("button", { name: /^View photo/ }).click();
      await parts.host.locator(".viewer img").waitFor();
    },
  },
  "video-and-place": {
    act: received((_, { network: { api } }) => [giveVideo(api, { caption: "Workshop tour" }), PLACE, LINK]),
  },
  "inline-buttons": { act: received(() => [PROMPTS.buttons]) },
  "inline-list": { act: received(() => [PROMPTS.list]) },
  "inline-calendar": { act: received(() => [PROMPTS.date]) },
  "inline-rating": { act: received(() => [PROMPTS.csat]) },
  "choices-answered": {
    act: async (parts, page, visited) => {
      await received(() => [PROMPTS.buttons])(parts, page, visited);
      await parts.received.getByRole("button", { name: "Basic" }).click();
      await parts.sent.last().getByText("Sent").waitFor();
    },
  },
  "attach-menu": {
    act: async (_, page, visited) => {
      const { menuButton, menu } = await begin(page, visited);
      await menuButton.click();
      await menu.waitFor();
    },
  },
  "files-tray": {
    act: async (parts, page, visited) => {
      await begin(page, visited);
      await pickFiles(page, parts);
    },
  },
  "files-uploading": {
    act: async (_, page, visited) => {
      const { api, host } = await begin(page, visited);
      api.files.verdicts.set("secret.pdf", "FILE_ENCRYPTED");
      api.files.scanMs = 0;
      await host.locator("input[type=file]").setInputFiles(pdf("secret.pdf"));
      await host.getByRole("button", { name: "Send 1 file" }).click();
      await host.locator(".upload .failure").waitFor({ timeout: 10_000 });
      await slowTransfers(page);
      const picture = await drawLamp(page);
      await host
        .locator("input[type=file]")
        .setInputFiles([upload("hallway.jpg", "image/jpeg", picture), pdf("brief.pdf")]);
      await host.getByRole("button", { name: "Send 2 files" }).click();
      await host.getByRole("progressbar").first().waitFor();
      await pause(450);
    },
  },
  "voice-recording": {
    act: async (_, page, visited) => {
      const { host } = await begin(page, visited);
      await host.getByRole("button", { name: "Record a voice message" }).click();
      await host.locator(".recorder .time").getByText("0:01").waitFor();
    },
  },
  "location-sheet": {
    context: HERE,
    act: async (_, page, visited) => {
      const { menuButton, menu, host } = await begin(page, visited);
      await menuButton.click();
      await menu.getByRole("menuitem", { name: "Location" }).click();
      await host.locator(".location-sheet .map").waitFor();
      await host.getByRole("textbox", { name: /Name of the place/ }).fill("Workshop Showroom");
    },
  },
  "emoji-picker": {
    act: async (_, page, visited) => {
      const { api, host, received: bubbles } = await begin(page, visited);
      api.say(api.lead, "Your oak lamp is ready for dispatch.");
      await bubbles.last().waitFor();
      await pause(300);
      await bubbles.last().click();
      await host.getByRole("button", { name: "React" }).click();
      await host.locator(".emojis").waitFor();
    },
  },
};
