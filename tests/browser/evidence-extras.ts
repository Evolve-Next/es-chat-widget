/** What evidence.ts records of files, voice notes, choices, dates, locations and reactions. */
import type { BrowserContextOptions, Locator, Page } from "@playwright/test";

import type { Chat, PageOptions, Visit } from "./harness.ts";
import { chat, embedCode, SITE, startChat } from "./harness.ts";
import { give, giveSound, giveVideo, LINK, pdf, PLACE, PROMPTS, upload } from "./samples.ts";

interface Scene {
  context?: BrowserContextOptions;
  page?: PageOptions;
  act: (parts: Chat, page: Page, visited: Visit) => Promise<unknown>;
}

const PHONE = { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const HERE: BrowserContextOptions = {
  geolocation: { latitude: 28.6129, longitude: 77.2295 },
  permissions: ["geolocation"],
};
const ARABIC: PageOptions = { settings: "arabic", html: { attributes: 'dir="rtl"' } };
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const LAMP = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" width="640" height="480">
  <defs><radialGradient id="g"><stop offset="0" stop-color="#fff7d6"/><stop offset="1" stop-color="#fff7d600"/></radialGradient></defs>
  <rect width="640" height="480" fill="#9a6b4f"/><rect y="350" width="640" height="130" fill="#5b3a29"/>
  <circle cx="320" cy="210" r="230" fill="url(#g)"/><path d="M250 110h140l50 140H200Z" fill="#f2b84b"/>
  <rect x="311" y="250" width="18" height="110" fill="#2f2f33"/><ellipse cx="320" cy="368" rx="80" ry="16" fill="#2f2f33"/></svg>`;
let lamp: Promise<Buffer> | undefined;
/** A photo of a lamp, as far as a test has one. */
const drawLamp = (page: Page) =>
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

const glide = async (page: Page, to: Locator) => {
  await to.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await to.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2, { steps: 20 });
  await pause(250);
  await page.mouse.click(x + width / 2, y + height / 2);
  await pause(800);
};
const press = async (page: Page, key: string) => {
  await page.evaluate((name) => (window as unknown as { showKey?(name: string): void }).showKey?.(name), key);
  await page.keyboard.press(key);
  await pause(500);
};

/** The API and the storage are in this process, so a transfer has no steps: the page counts them as a slow line would. */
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
  await parts.host.getByRole("button", { name: "Attach" }).waitFor();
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
const reactTo = async (page: Page, row: Locator, name: string) => {
  await glide(page, row.getByRole("button", { name: "React" }));
  await glide(page, row.getByRole("button", { name }));
};
const pickFiles = async (page: Page, { host }: Chat) => {
  const picture = await drawLamp(page);
  await host
    .locator("input[type=file]")
    .setInputFiles([
      upload("hallway.jpg", "image/jpeg", picture),
      upload("bedroom.jpg", "image/jpeg", picture),
      upload("Floor plan.pdf", "application/pdf", "%PDF-1.4"),
      upload("Bank statement.pdf", "application/pdf", "%PDF-1.4"),
      upload("Measurements.csv", "text/csv", "a,b"),
    ]);
  await host.locator(".tray img").last().waitFor();
};

/** Received, one after the other. */
const received =
  (make: (page: Page, visited: Visit) => unknown[] | Promise<unknown[]>): Scene["act"] =>
  async (_, page, visited) => {
    const { api, host } = await begin(page, visited);
    for (const content of await make(page, visited)) api.say(api.lead, content as Record<string, unknown>);
    await pause(800);
    if (await host.locator(".picture-open").count()) await drawn(host);
  };
const answered =
  (prompt: keyof typeof PROMPTS, choose: (parts: Chat) => Promise<unknown>): Scene["act"] =>
  async (parts, page, visited) => {
    await received(() => [PROMPTS[prompt]])(parts, page, visited);
    await choose(parts);
    await parts.sent.last().getByText("Sent").waitFor();
  };
const choose = (name: string) => (parts: Chat) => parts.received.last().getByRole("button", { name }).click();

export const extraShots: Record<string, Scene> = {
  "extra-01-photo": { act: received(async (page, visited) => [await lampPhoto(page, visited)]) },
  "extra-02-photo-full-screen": {
    act: async (parts, page, visited) => {
      await received(async () => [await lampPhoto(page, visited)])(parts, page, visited);
      await parts.received.getByRole("button", { name: /^View photo/ }).click();
      await parts.host.locator(".viewer img").waitFor();
    },
  },
  "extra-03-video-and-sounds": {
    act: received((_, { network: { api } }) => [
      giveVideo(api, { caption: "How it is made" }),
      giveSound(api, { filename: "workshop.wav" }),
      giveSound(api, { voice: true }),
    ]),
  },
  "extra-04-video-playing": {
    act: async (parts, page, visited) => {
      await received((_, { network: { api } }) => [giveVideo(api)])(parts, page, visited);
      await parts.received.getByRole("button", { name: /^Play/ }).click();
      await parts.received.locator("video").waitFor();
      await parts.received.locator("video").hover();
    },
  },
  "extra-05-document-and-location": { act: received((_, visited) => [brief(visited), PLACE]) },
  "extra-06-link-and-unknown": {
    act: async (parts, page, visited) => {
      const { api } = await begin(page, visited);
      api.lead.messages.push({
        id: "msg_hologram",
        sender: "business",
        created_at: new Date().toISOString(),
        type: "hologram",
      });
      api.say(api.lead, LINK);
      await page.reload();
      await parts.launcher.click();
      await parts.received.last().waitFor();
    },
  },
  "extra-07-unavailable-and-failed": {
    act: async (parts, page, visited) => {
      const { api } = visited.network;
      await received(() => [
        { type: "image", image: { id: "media_gone", available: false, caption: "Our shop" } },
        giveSound(api, { voice: true }),
      ])(parts, page, visited);
      api.files.isSuspended = true;
      await parts.received.last().getByRole("button", { name: /^Play/ }).click();
      await parts.received.last().getByText("could not be loaded").waitFor();
    },
  },
  "extra-10-buttons": { act: received(() => [PROMPTS.buttons]) },
  "extra-11-buttons-answered": { act: answered("buttons", choose("Basic")) },
  "extra-12-list": { act: received(() => [PROMPTS.list]) },
  "extra-13-list-open": {
    act: async (parts, page, visited) => {
      await received(() => [PROMPTS.list])(parts, page, visited);
      await choose("Departments")(parts);
    },
  },
  "extra-14-list-answered": {
    act: answered("list", async (parts) => {
      await choose("Departments")(parts);
      await parts.host.locator(".row").first().click();
    }),
  },
  "extra-15-date": { act: received(() => [PROMPTS.date]) },
  "extra-16-date-open": {
    act: async (parts, page, visited) => {
      await received(() => [PROMPTS.date])(parts, page, visited);
      await choose("Choose a date")(parts);
    },
  },
  "extra-17-date-answered": {
    act: answered("date", async (parts) => {
      await choose("Choose a date")(parts);
      await parts.host.locator(".day").nth(1).click();
    }),
  },
  "extra-18-rating": { act: received(() => [PROMPTS.csat]) },
  "extra-19-rating-answered": { act: answered("csat", choose("Good")) },
  "extra-20-too-late": {
    act: async (parts, page, visited) => {
      await received(() => [PROMPTS.buttons])(parts, page, visited);
      const { api } = visited.network;
      // The bot has moved on, and this page does not know it yet
      const prompt = api.lead.messages.at(-1)!;
      prompt.interactive = { ...(prompt.interactive as object), state: "closed" };
      await choose("Pro")(parts);
      await parts.received.getByText("no longer available").waitFor();
    },
  },
  "extra-21-date-last-month": {
    act: async (parts, page, visited) => {
      await received(() => [PROMPTS.date])(parts, page, visited);
      await choose("Choose a date")(parts);
      await parts.host.getByRole("button", { name: "Next month" }).focus();
      await page.keyboard.press("Enter");
    },
  },
  "extra-30-attach-menu": {
    act: async (_, page, visited) => {
      const { host } = await begin(page, visited);
      await host.getByRole("button", { name: "Attach" }).click();
    },
  },
  "extra-31-five-files": {
    act: async (parts, page, visited) => {
      await begin(page, visited);
      await pickFiles(page, parts);
      await parts.host.getByRole("textbox", { name: /hallway/ }).fill("It should hang here");
    },
  },
  "extra-32-files-on-their-way": {
    act: async (parts, page, visited) => {
      const { api } = await begin(page, visited);
      api.files.verdicts.set("Bank statement.pdf", "FILE_ENCRYPTED");
      await slowTransfers(page);
      await pickFiles(page, parts);
      await parts.host.getByRole("button", { name: "Send 5 files" }).click();
      await parts.host.getByRole("progressbar").first().waitFor();
      await pause(700);
    },
  },
  "extra-33-one-of-five-failed": {
    act: async (parts, page, visited) => {
      const { api } = await begin(page, visited);
      api.files.scanMs = 100;
      api.files.verdicts.set("Bank statement.pdf", "FILE_ENCRYPTED");
      await pickFiles(page, parts);
      await parts.host.getByRole("button", { name: "Send 5 files" }).click();
      await parts.host.locator(".upload .failure").waitFor();
      await parts.sent.nth(5).waitFor();
      await pause(1500);
    },
  },
  "extra-34-refused-files": {
    act: async (_, page, visited) => {
      const { host } = await begin(page, visited);
      await host
        .locator("input[type=file]")
        .setInputFiles([
          pdf("Order.pdf"),
          upload("page.html", "text/html"),
          upload("Film.mov", "video/quicktime", Buffer.alloc(17 * 1024 * 1024)),
        ]);
    },
  },
  "extra-35-checking-file": {
    act: async (_, page, visited) => {
      const { api, host } = await begin(page, visited);
      api.files.scannerWorks = false;
      await host.locator("input[type=file]").setInputFiles(pdf("Order.pdf"));
      await host.getByRole("button", { name: "Send 1 file" }).click();
      await host.getByText("Checking file…").first().waitFor();
    },
  },
  "extra-36-picture-too-large": {
    act: async (_, page, visited) => {
      const { api, host } = await begin(page, visited);
      api.files.scanMs = 100;
      api.files.verdicts.set("Panorama.jpg", "FILE_TOO_LARGE");
      await host.locator("input[type=file]").setInputFiles(upload("Panorama.jpg", "image/jpeg", await drawLamp(page)));
      await host.getByRole("button", { name: "Send 1 file" }).click();
      await host.locator(".upload .failure").waitFor();
    },
  },
  "extra-37-chat-takes-no-files": {
    act: async (parts, page, visited) => {
      const { api, host } = await begin(page, visited);
      await parts.field.fill("I also have a question about");
      api.refuseNext("POST /uploads", "CHAT_UNAVAILABLE", 10);
      await host.locator("input[type=file]").setInputFiles([pdf("Order.pdf"), pdf("Room plan.pdf")]);
      await host.getByRole("button", { name: "Send 2 files" }).click();
      await parts.unavailable.waitFor();
    },
  },
  "extra-40-recording": {
    act: async (_, page, visited) => {
      const { host } = await begin(page, visited);
      await host.getByRole("button", { name: "Record a voice message" }).click();
      await host.locator(".recorder .time").getByText("0:02").waitFor();
    },
  },
  "extra-41-recording-to-send": {
    act: async (_, page, visited) => {
      const { host } = await begin(page, visited);
      await host.getByRole("button", { name: "Record a voice message" }).click();
      await host.locator(".recorder .time").getByText("0:02").waitFor();
      await host.getByRole("button", { name: "Stop" }).click();
    },
  },
  "extra-42-microphone-blocked": {
    act: async (_, page, visited) => {
      await page.evaluate(() => {
        navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError"));
      });
      const { host } = await begin(page, visited);
      await host.getByRole("button", { name: "Record a voice message" }).click();
      await host.locator(".problem").waitFor();
    },
  },
  "extra-43-location-to-confirm": {
    context: HERE,
    act: async (_, page, visited) => {
      const { host } = await begin(page, visited);
      await host.getByRole("button", { name: "Attach" }).click();
      await host.getByRole("menuitem", { name: "Location" }).click();
      await host.getByRole("textbox", { name: /Name of the place/ }).fill("India Gate");
    },
  },
  "extra-44-recording-not-sent": {
    act: async (_, page, visited) => {
      const { api, host } = await begin(page, visited);
      await host.getByRole("button", { name: "Record a voice message" }).click();
      await host.locator(".recorder .time").getByText("0:02").waitFor();
      api.end(api.lead, "CONVERSATION_EXPIRED");
      await host.locator(".problem").waitFor();
    },
  },
  "extra-50-emoji": {
    act: async (_, page, visited) => {
      const { api, host } = await begin(page, visited);
      api.say(api.lead, "Your lamp is on its way 📦");
      await host.getByRole("button", { name: "React" }).click();
    },
  },
  "extra-51-reacted": {
    act: async (_, page, visited) => {
      const { api, host } = await begin(page, visited);
      const message = api.say(api.lead, "Your lamp is on its way 📦");
      await host.getByRole("button", { name: "React" }).click();
      await host.getByRole("button", { name: "Heart" }).click();
      api.react(api.lead, message.id, "👍");
    },
  },
  "extra-60-rtl-files": {
    page: ARABIC,
    act: received(async (page, visited) => [
      await lampPhoto(page, visited, { caption: "مصباح من خشب البلوط" }),
      brief(visited),
      giveSound(visited.network.api, { voice: true }),
    ]),
  },
  "extra-61-rtl-choices": { page: ARABIC, act: received(() => [PROMPTS.buttons, PROMPTS.list, PROMPTS.csat]) },
  "extra-62-rtl-five-files": {
    page: ARABIC,
    act: async (parts, page, visited) => (await begin(page, visited), pickFiles(page, parts)),
  },
  "extra-70-phone-files": {
    context: PHONE,
    act: received(async (page, visited) => [
      await lampPhoto(page, visited),
      brief(visited),
      giveSound(visited.network.api, { voice: true }),
    ]),
  },
  "extra-71-phone-list": {
    context: PHONE,
    act: async (parts, page, visited) => {
      await received(() => [PROMPTS.list])(parts, page, visited);
      await choose("Departments")(parts);
    },
  },
  "extra-72-phone-date": {
    context: { ...PHONE, viewport: { width: 320, height: 568 } },
    act: async (parts, page, visited) => {
      await received(() => [PROMPTS.date])(parts, page, visited);
      await choose("Choose a date")(parts);
    },
  },
  "extra-73-phone-five-files": {
    context: PHONE,
    act: async (parts, page, visited) => (await begin(page, visited), pickFiles(page, parts)),
  },
  "extra-74-zoom-200-files": {
    context: { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 },
    act: async (parts, page, visited) => (await begin(page, visited), pickFiles(page, parts)),
  },
  "extra-80-light-brand-colour": {
    page: { settings: "light-colour" },
    act: async (parts, page, visited) => {
      await answered("buttons", choose("Pro"))(parts, page, visited);
      const { api } = visited.network;
      api.say(api.lead, brief(visited));
      api.say(api.lead, PROMPTS.csat);
      await parts.received.nth(2).waitFor();
    },
  },
  "extra-81-forced-colours": {
    context: { forcedColors: "active" },
    act: async (parts, page, visited) => {
      await answered("buttons", choose("Pro"))(parts, page, visited);
      const { api } = visited.network;
      api.say(api.lead, giveSound(api, { voice: true }));
      api.say(api.lead, PROMPTS.csat);
      await parts.received.nth(2).waitFor();
    },
  },
};

export const extraVideos: Record<string, Scene> = {
  "extra-received-files": {
    act: async (_, page, visited) => {
      const { api, received: bubbles, host } = await begin(page, visited);
      api.say(api.lead, await lampPhoto(page, visited));
      await drawn(host);
      await pause(700);
      await glide(page, bubbles.last().getByRole("button", { name: /^View photo/ }));
      await pause(900);
      await glide(page, host.locator(".viewer").getByRole("button", { name: "Close" }));
      api.say(api.lead, giveVideo(api, { caption: "How it is made" }));
      await pause(600);
      await glide(page, bubbles.last().getByRole("button", { name: /^Play/ }));
      await pause(2200);
      api.say(api.lead, giveSound(api, { voice: true }));
      await pause(600);
      await glide(page, bubbles.last().getByRole("button", { name: /^Play/ }));
      await pause(2500);
      api.say(api.lead, brief(visited));
      await pause(600);
      await glide(page, bubbles.last().getByRole("button", { name: /^Download/ }));
      api.say(api.lead, PLACE);
      await pause(1500);
    },
  },
  "extra-choices": {
    act: async (_, page, visited) => {
      const { api, received: bubbles, host, sent } = await begin(page, visited);
      const ask = async (prompt: keyof typeof PROMPTS) => (api.say(api.lead, PROMPTS[prompt]), pause(900));
      await ask("buttons");
      await glide(page, bubbles.last().getByRole("button", { name: "Pro" }));
      await sent.last().getByText("Sent").waitFor();
      await ask("list");
      await glide(page, bubbles.last().getByRole("button", { name: "Departments" }));
      await glide(page, host.locator(".row").first());
      await ask("date");
      await glide(page, bubbles.last().getByRole("button", { name: "Choose a date" }));
      await glide(page, host.getByRole("button", { name: "Next month" }));
      await glide(page, host.getByRole("button", { name: "Previous month" }));
      await glide(page, host.locator(".day").nth(1));
      await ask("csat");
      await glide(page, bubbles.last().getByRole("button", { name: "Good" }));
      await pause(1200);
    },
  },
  "extra-keyboard": {
    act: async (_, page, visited) => {
      const { api, received: bubbles } = await begin(page, visited);
      api.say(api.lead, PROMPTS.list);
      await bubbles.last().getByRole("button", { name: "Departments" }).focus();
      for (const key of ["Enter", "Tab", "Tab", "Escape", "Enter", "Tab", "Enter"]) await press(page, key);
      api.say(api.lead, PROMPTS.date);
      await bubbles.last().getByRole("button", { name: "Choose a date" }).focus();
      for (const key of ["Enter", "ArrowDown", "ArrowRight", "ArrowLeft", "Enter"]) await press(page, key);
      api.say(api.lead, "See you then!");
      await bubbles.last().getByText("See you").waitFor();
      await page.locator("es-webchat").getByRole("button", { name: "React" }).last().focus();
      for (const key of ["Enter", "ArrowRight", "Enter"]) await press(page, key);
      await pause(1200);
    },
  },
  "extra-two-tabs-one-choice": {
    page: { embeds: 0 },
    act: async (_, page, { network }) => {
      const side = (name: string) => `<iframe title="${name}" src="/tab"></iframe>`;
      const css = "body{margin:0;display:flex;height:100vh}iframe{flex:1;border:0;border-inline-end:2px solid #333}";
      const fulfill = (path: string, body: string) =>
        page.route(`${SITE}${path}`, (route) => route.fulfill({ contentType: "text/html", body }));
      await fulfill(
        "tab",
        `<!doctype html><title>Acme Store</title><h1 style="font:600 24px system-ui;margin:24px">Acme Store</h1>${embedCode()}`,
      );
      await fulfill("both", `<!doctype html><style>${css}</style>${side("one")}${side("two")}`);
      await page.goto(`${SITE}both`);
      const [one, two] = ["one", "two"].map((name) => chat(page.frameLocator(`iframe[title=${name}]`)));
      await one!.launcher.click();
      await two!.launcher.click();
      await one!.field.fill("Hello");
      await one!.send.click();
      await two!.sent.last().getByText("Sent").waitFor();
      const { api } = network;
      api.say(api.lead, PROMPTS.buttons);
      await pause(1000);
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let isFirst = true;
      await page.route(/\/webchat\/messages$/, async (route) => {
        if (route.request().method() === "POST" && isFirst) {
          isFirst = false;
          await held;
        }
        await route.fallback();
      });
      await glide(page, two!.received.last().getByRole("button", { name: "Basic" }));
      await glide(page, one!.received.last().getByRole("button", { name: "Pro" }));
      await pause(600);
      release();
      await two!.received.getByText("no longer available").waitFor();
      await pause(2000);
    },
  },
  "extra-five-files": {
    act: async (parts, page, visited) => {
      const { api, host } = await begin(page, visited);
      api.files.verdicts.set("Bank statement.pdf", "FILE_ENCRYPTED");
      await slowTransfers(page);
      await glide(page, host.getByRole("button", { name: "Attach" }));
      const chooser = page.waitForEvent("filechooser");
      await glide(page, host.getByRole("menuitem", { name: "Photo, video or file" }));
      await chooser;
      await pickFiles(page, parts);
      await pause(700);
      await host.getByRole("textbox", { name: /hallway/ }).pressSequentially("It should hang here", { delay: 40 });
      await glide(page, host.getByRole("button", { name: "Send 5 files" }));
      await host.locator(".upload .failure").waitFor({ timeout: 25_000 });
      await parts.sent.filter({ hasText: "Measurements" }).getByText("Sent").waitFor({ timeout: 25_000 });
      await pause(1500);
      await glide(page, host.getByRole("button", { name: /^Remove: Bank/ }));
      await pause(1000);
    },
  },
  "extra-voice-note": {
    act: async (_, page, visited) => {
      const { api, host, sent } = await begin(page, visited);
      api.files.scanMs = 1200;
      await glide(page, host.getByRole("button", { name: "Record a voice message" }));
      await pause(2300);
      await glide(page, host.getByRole("button", { name: "Stop" }));
      await glide(page, host.locator(".recorder").getByRole("button", { name: /^Play/ }));
      await pause(1500);
      await glide(page, host.getByRole("button", { name: "Send", exact: true }));
      await sent.nth(1).getByText("Sent").waitFor({ timeout: 15_000 });
      await glide(page, sent.last().getByRole("button", { name: /^Play/ }));
      await pause(2000);
    },
  },
  "extra-location": {
    context: HERE,
    act: async (_, page, visited) => {
      const { host, sent } = await begin(page, visited);
      await glide(page, host.getByRole("button", { name: "Attach" }));
      await glide(page, host.getByRole("menuitem", { name: "Location" }));
      await host.getByRole("textbox", { name: /Name of the place/ }).pressSequentially("India Gate", { delay: 60 });
      await glide(page, host.getByRole("button", { name: "Send location" }));
      await sent.last().getByText("India Gate").waitFor();
      await pause(1500);
    },
  },
  "extra-reactions": {
    act: async (_, page, visited) => {
      const { api, message } = await begin(page, visited);
      api.say(api.lead, "Your lamp is on its way 📦");
      await pause(700);
      const row = message.last();
      await reactTo(page, row, "Thumbs up");
      await reactTo(page, row, "Heart");
      await reactTo(page, row, "Heart");
      api.refuseNext("POST /messages", "VALIDATION_FAILED");
      await reactTo(page, row, "Thank you");
      await row.getByText("was not sent").waitFor();
      await pause(1500);
    },
  },
  "extra-switched-off": {
    act: async (_, page, visited) => {
      const { api, host } = await begin(page, visited);
      api.files.scannerWorks = false;
      await host.locator("input[type=file]").setInputFiles(pdf("Order.pdf"));
      await pause(700);
      await glide(page, host.getByRole("button", { name: "Send 1 file" }));
      await host.getByText("Checking file…").first().waitFor();
      await pause(1200);
      api.business.takesUploads = false;
      api.files.scannerWorks = true;
      await host.getByText("File sharing is off").first().waitFor({ timeout: 25_000 });
      await pause(2500);
    },
  },
  "extra-phone": {
    context: { ...PHONE, ...HERE, deviceScaleFactor: 1 },
    act: async (parts, page, visited) => {
      const { api, host, received: bubbles } = await begin(page, visited);
      api.say(api.lead, await lampPhoto(page, visited));
      await drawn(host);
      await pause(800);
      await bubbles
        .last()
        .getByRole("button", { name: /^View photo/ })
        .tap();
      await pause(1200);
      await host.locator(".viewer").getByRole("button", { name: "Close" }).tap();
      api.say(api.lead, PROMPTS.date);
      await pause(900);
      await bubbles.last().getByRole("button", { name: "Choose a date" }).tap();
      await pause(1200);
      await host.locator(".day").first().tap();
      await pause(1200);
      await pickFiles(page, parts);
      await pause(1200);
      await host.getByRole("button", { name: "Send 5 files" }).tap();
      await pause(3500);
    },
  },
};
