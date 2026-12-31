/** Files, voice notes and locations on the screen, against the built files and the API in memory. */
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import type { PageOptions } from "./harness.ts";
import { focused, readAll, startChat, visit } from "./harness.ts";
import {
  bytes,
  give,
  giveDocument,
  givePhoto,
  giveSound,
  giveVideo,
  microphoneOptions,
  pdf,
  photo,
  PLACE,
  silence,
  upload,
} from "./samples.ts";

test.use({ launchOptions: async ({ browserName }, use) => use(microphoneOptions(browserName)) });

const start = async (page: Page, options: PageOptions = {}) => {
  let dialogs = 0;
  page.on("dialog", (dialog) => (dialogs++, dialog.dismiss()));
  const { network, errors, requests } = await visit(page, options);
  const { api } = network;
  api.files.scanMs = 100;
  const parts = await startChat(page, network);
  const { host } = parts;
  const attach = host.getByRole("button", { name: "Chat menu" });
  return {
    ...parts,
    api,
    network,
    requests,
    attach,
    input: host.locator("input[type=file]"),
    tray: host.locator(".tray"),
    uploads: host.locator(".upload"),
    viewer: host.locator(".viewer"),
    of: (type: string) => api.lead.messages.filter((message) => message.type === type),
    finish() {
      expect(errors).toEqual([]);
      expect(api.violations).toEqual([]);
      expect(dialogs).toBe(0);
    },
  };
};

test("a photo: the small one in the chat, the whole one on the screen, and back by keyboard", async ({ page }) => {
  const { api, received, viewer, dialog, host, finish } = await start(page);
  api.say(api.lead, givePhoto(api, { caption: "*Front* view" }));
  const opener = received.getByRole("button", { name: "View photo: *Front* view" });
  const small = opener.locator("img");
  await expect.poll(() => small.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(160);
  await expect(received.locator("strong")).toHaveText("Front");
  expect(api.count("GET /files/:id")).toBe(1);
  await opener.focus();
  await page.keyboard.press("Enter");
  const large = viewer.getByRole("img", { name: "Photo: *Front* view" });
  await expect.poll(() => large.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(640);
  expect(await viewer.boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
  // Tab stays in the picture: download, close, and around again
  const stops = [await focused(page)];
  for (let index = 0; index < 2; index++) {
    await page.keyboard.press("Tab");
    stops.push(await focused(page));
  }
  expect(stops).toEqual(["Close", "Download photo", "Close"]);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(opener).toBeFocused();
  // The message field can be reached again
  await host.getByRole("textbox", { name: "Message" }).fill("Nice");
  finish();
});

test("a picture that is not on the screen is not loaded", async ({ page }) => {
  const parts = await start(page);
  const { api, network, received, launcher, host, finish } = parts;
  api.say(api.lead, givePhoto(api));
  for (let index = 0; index < 20; index++) api.say(api.lead, `Message ${index}`);
  await expect(received).toHaveCount(21);
  await readAll(parts, network);
  await page.reload();
  const before = api.count("GET /files/:id");
  await launcher.click();
  await expect(received.last()).toBeInViewport();
  await page.waitForTimeout(300);
  expect(api.count("GET /files/:id")).toBe(before);
  await host.locator(".conversation").evaluate((view) => (view.scrollTop = 0));
  await expect(received.first().locator("img")).toBeVisible();
  finish();
});

test("a video plays in the chat with its own controls, and loads only then", async ({ page }) => {
  const { api, received, finish } = await start(page);
  api.say(api.lead, giveVideo(api, { caption: "Demo" }));
  const play = received.getByRole("button", { name: "Play: Video: Demo" });
  await expect(play).toContainText("0:03");
  await expect(play.locator("img")).toBeVisible();
  const before = api.count("GET /files/:id");
  await play.click();
  const video = received.locator("video");
  await expect(video).toHaveAttribute("controls", "");
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.2);
  expect(api.count("GET /files/:id")).toBe(before + 1);
  finish();
});

test("sounds: play, pause, seek by keyboard, and never two at once", async ({ page }) => {
  const { api, received, finish } = await start(page);
  // Longer than any wait in here: it stops only when something stops it
  api.say(api.lead, {
    type: "audio",
    audio: give(api, "audio/wav", silence(60), { filename: "jingle.wav", duration_seconds: 60, voice: false }),
  });
  api.say(api.lead, giveSound(api, { voice: true }));
  const [song, voice] = [received.first(), received.last()];
  await expect(song).toContainText("jingle.wav");
  await expect(song.locator(".time")).toHaveText("1:00");
  await song.getByRole("button", { name: "Play: Audio" }).click();
  await expect(song.getByRole("button", { name: "Pause: Audio" })).toBeVisible();
  await expect(song.locator(".time")).toHaveText(/^0:0[1-3] \/ 1:00$/);
  await voice.getByRole("button", { name: "Play: Voice message" }).click();
  await expect(voice.getByRole("button", { name: "Pause: Voice message" })).toBeVisible();
  await expect(song.getByRole("button", { name: "Play: Audio" })).toBeVisible();
  await voice.getByRole("button", { name: "Pause: Voice message" }).click();
  const slider = song.getByRole("slider", { name: "Position: Audio" });
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "0:00 of 1:00");
  await slider.fill("4");
  await expect(slider).toHaveAttribute("aria-valuetext", "0:04 of 1:00");
  finish();
});

test("a sound starts where the Visitor put the slider before it was loaded", async ({ page }) => {
  const { api, received, finish } = await start(page);
  // So long that it neither ends nor gets there by itself while this waits
  api.say(api.lead, {
    type: "audio",
    audio: give(api, "audio/wav", silence(60), { duration_seconds: 60, voice: false }),
  });
  const slider = received.getByRole("slider", { name: "Position: Audio" });
  await slider.fill("30");
  await received.getByRole("button", { name: "Play: Audio" }).click();
  // Both in one look, as the sound goes on
  const times = () =>
    received.evaluate((bubble) =>
      [
        bubble.querySelector(".time")!.textContent,
        bubble.querySelector(".seek")!.getAttribute("aria-valuetext"),
      ].join(),
    );
  await expect.poll(times, { intervals: [50] }).toMatch(/^0:(3\d) \/ 1:00,0:\1 of 1:00$/);
  finish();
});

test("a document: name, type, size and caption, saved under its name", async ({ page }) => {
  const { api, received, finish } = await start(page);
  api.say(api.lead, giveDocument(api, { caption: "Project brief", size: 245_760 }));
  await expect(received).toContainText("brief.pdf");
  await expect(received).toContainText("PDF · 240 KB");
  await expect(received).toContainText("Project brief");
  const download = page.waitForEvent("download");
  await received.getByRole("button", { name: "Download brief.pdf" }).click();
  expect((await download).suggestedFilename()).toBe("brief.pdf");
  finish();
});

test("what looks like a picture and is a page, a drawing with a script, and names that lie", async ({ page }) => {
  const { api, received, host, finish } = await start(page);
  const script = "<script>window.hacked = true; alert(1)</script>";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(2)">${script}</svg>`;
  api.say(api.lead, { type: "image", image: give(api, "text/html", script, { filename: "photo.jpg" }) });
  api.say(api.lead, { type: "image", image: give(api, "image/svg+xml", svg, { filename: "logo.svg" }) });
  api.say(api.lead, { type: "image", image: give(api, "image/png", "no picture", { filename: "broken.png" }) });
  api.say(api.lead, { type: "document", document: give(api, "text/html", script, { filename: "page.html" }) });
  api.say(api.lead, {
    type: "document",
    document: give(api, "application/pdf", script, { filename: `\u202Efdp.${"<img src=x onerror=alert(3)>"}.exe` }),
  });
  await expect(received).toHaveCount(5);
  // Without previews the original loads only when opened
  for (const bubble of await received.all()) {
    await bubble.scrollIntoViewIfNeeded();
    const opener = bubble.getByRole("button", { name: "View photo" });
    if (await opener.count()) await opener.click();
    await expect(bubble.getByRole("button", { name: /^Download/ })).toBeVisible();
  }
  // Nothing of it is shown as a picture or a page: only to be saved, with the ending of an allowed format or none
  await expect(received.getByRole("button", { name: /^Download/ })).toHaveCount(5);
  await expect(host.locator(".message :is(img, iframe, object, embed)")).toHaveCount(0);
  const names = [];
  for (const button of await received.getByRole("button", { name: /^Download/ }).all()) {
    const download = page.waitForEvent("download");
    await button.click();
    names.push((await download).suggestedFilename());
  }
  expect(names.map((name) => name.split(".").at(-1))).toEqual(["jpg", "bin", "png", "bin", "pdf"]);
  expect(page.context().pages()).toHaveLength(1);
  expect(await page.evaluate(() => (window as unknown as { hacked?: boolean }).hacked)).toBeUndefined();
  finish();
});

test("removed, revoked and suspended files say so, and the words stay", async ({ page }) => {
  const { api, received, host, finish } = await start(page);
  api.say(api.lead, { type: "image", image: { id: "media_gone", available: false, caption: "Our shop" } });
  const document_ = giveDocument(api);
  api.say(api.lead, document_);
  api.say(api.lead, giveSound(api, { voice: true }));
  const photo_ = give(api, "image/jpeg", bytes("photo.jpg"));
  api.files.remove(photo_.id);
  api.say(api.lead, { type: "image", image: photo_ });
  const gone = "This attachment is no longer available";
  await expect(received.nth(0)).toHaveText(`${gone}Our shop`);
  await received.nth(3).getByRole("button", { name: "View photo" }).click();
  await expect(received.nth(3)).toContainText(gone);

  // Taken back while the Visitor has the chat open
  api.files.remove(document_.document.id);
  await received.nth(1).getByRole("button", { name: "Download brief.pdf" }).click();
  await expect(received.nth(1)).toHaveText(gone);

  api.files.isSuspended = true;
  const play = received.nth(2).getByRole("button", { name: "Play: Voice message" });
  await play.click();
  await expect(received.nth(2)).toContainText("This attachment could not be loaded. Please try again.");
  api.files.isSuspended = false;
  await play.click();
  await expect(received.nth(2).getByRole("button", { name: "Pause: Voice message" })).toBeVisible();
  await expect(host.locator(".composer")).toBeVisible();
  finish();
});

test("a location on a drawn map, with a link to a real one, and nobody is asked", async ({ page }) => {
  const { api, received, requests, finish } = await start(page);
  const before = requests.length;
  api.say(api.lead, PLACE);
  await expect(received).toContainText("India Gate");
  await expect(received).toContainText("New Delhi");
  const link = received.getByRole("link", { name: "Open in Maps (opens in a new tab)" });
  await expect(link).toHaveAttribute("href", "https://www.google.com/maps/search/?api=1&query=28.6129%2C77.2295");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await page.waitForTimeout(200);
  expect(requests.slice(before).filter((url) => !url.startsWith("https://api.easysocial.in/"))).toEqual([]);
  finish();
});

test.describe("sending files", () => {
  test("five of them, one is refused, and each is a message of its own", async ({ page }) => {
    const { api, attach, host, input, tray, uploads, sent, field, of, finish } = await start(page);
    api.files.verdicts.set("secret.pdf", "FILE_ENCRYPTED");
    await field.fill("My draft");
    await attach.click();
    const chooser = page.waitForEvent("filechooser");
    await host.getByRole("menuitem", { name: "Photo, video or file" }).click();
    await (await chooser).setFiles([photo(), pdf("secret.pdf"), pdf("brief.pdf")]);
    await expect(tray.locator("img")).toBeVisible();
    await expect(field).toBeHidden();
    await expect(tray.getByRole("button", { name: "Send 3 files" })).toBeFocused();
    await input.setInputFiles([pdf("one.pdf"), pdf("two.pdf"), pdf("three.pdf")]);
    await expect(tray.locator(".picked li")).toHaveCount(5);
    await expect(tray.locator(".refused")).toHaveText("three.pdfYou can send up to 5 files at a time.");
    await tray.getByRole("textbox", { name: "Caption for front.jpg" }).fill("Front *view*");
    await tray.getByRole("button", { name: "Send 5 files" }).click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("My draft");
    await expect(uploads).toHaveCount(1, { timeout: 15_000 });
    await expect(uploads).toContainText("This file is protected with a password");
    await expect(uploads.getByRole("button", { name: /^Try again/ })).toHaveCount(0);
    expect(
      of("document")
        .map(({ document }) => (document as { filename: string }).filename)
        .sort(),
    ).toEqual(["brief.pdf", "one.pdf", "two.pdf"]);
    expect(of("image")[0]).toMatchObject({ image: { caption: "Front *view*" } });
    expect(api.files.overbooked).toBe(0);
    // The Visitor's own picture is still available locally
    await sent.locator(".picture").scrollIntoViewIfNeeded();
    await expect(sent.locator(".picture img")).toBeVisible();
    await uploads.getByRole("button", { name: "Remove: secret.pdf" }).click();
    await expect(uploads).toHaveCount(0);
    finish();
  });

  test("the same file can be picked again after it was put aside", async ({ page }) => {
    const { input, tray, uploads, of, finish } = await start(page);
    // As a browser does: it says nothing when somebody picks what the field holds already. Playwright always does
    const pick = () =>
      input.evaluate((field: HTMLInputElement) => {
        if (field.files![0]?.name === "brief.pdf") return;
        const choice = new DataTransfer();
        choice.items.add(new File(["%PDF-1.4"], "brief.pdf", { type: "application/pdf" }));
        field.files = choice.files;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      });
    await pick();
    await tray.getByRole("button", { name: "Cancel" }).click();
    await expect(tray).toBeHidden();
    await pick();
    await expect(tray.locator(".picked li")).toContainText("brief.pdf");
    await tray.getByRole("button", { name: "Send 1 file" }).click();
    await expect.poll(() => of("document").length, { timeout: 15_000 }).toBe(1);
    await expect(uploads).toHaveCount(0);
    finish();
  });

  test("a Visitor who reads further up sees the file go", async ({ page }) => {
    const parts = await start(page);
    const { api, network, host, received, input, tray, uploads, finish } = parts;
    for (let index = 0; index < 20; index++) api.say(api.lead, `Message ${index}`);
    await expect(received).toHaveCount(20);
    await readAll(parts, network);
    // The browser tells of it with the next frame. Until then the chat keeps the Visitor at the end when its size changes
    await host.locator(".conversation").evaluate(
      (view) =>
        new Promise<void>((resolve) => {
          view.addEventListener("scroll", () => resolve(), { once: true });
          view.scrollTop = 0;
        }),
    );
    network.storage = new Promise(() => {});
    await input.setInputFiles(pdf("brief.pdf"));
    await expect(received.last()).not.toBeInViewport();
    await tray.getByRole("button", { name: "Send 1 file" }).click();
    await expect(uploads).toBeInViewport({ ratio: 1 });
    finish();
  });

  test("cancel one, and try another one again", async ({ page }) => {
    const { api, network, input, tray, uploads, of, finish } = await start(page);
    let release = () => {};
    network.storage = new Promise<void>((resolve) => (release = resolve));
    api.files.verdicts.set("shaky.pdf", "PROCESSING_FAILED");
    await input.setInputFiles([pdf("wrong.pdf"), pdf("shaky.pdf")]);
    await tray.getByRole("button", { name: "Send 2 files" }).click();
    await expect(uploads.first().getByRole("progressbar")).toBeVisible();
    await uploads.getByRole("button", { name: "Cancel: wrong.pdf" }).click();
    await expect(uploads).toHaveCount(1);
    release();
    await expect(uploads).toContainText("This file could not be checked. Please try again.");
    api.files.verdicts.clear();
    await uploads.getByRole("button", { name: "Try again: shaky.pdf" }).click();
    await expect(uploads).toHaveCount(0, { timeout: 15_000 });
    expect(of("document")).toHaveLength(1);
    expect(api.files.reserved).toEqual([]);
    finish();
  });

  test("a check that takes a while says so, and text goes on", async ({ page }) => {
    const { api, input, tray, uploads, field, sent, finish } = await start(page);
    api.files.scannerWorks = false;
    await input.setInputFiles(pdf("brief.pdf"));
    await tray.getByRole("button", { name: "Send 1 file" }).click();
    await expect(uploads).toContainText("Checking file…");
    await field.fill("Meanwhile");
    await field.press("Enter");
    await expect(sent.filter({ hasText: "Meanwhile" })).toContainText("Sent");
    api.files.scannerWorks = true;
    await expect(uploads).toHaveCount(0, { timeout: 20_000 });
    finish();
  });

  const refusedHere: [string, ReturnType<typeof upload>, RegExp][] = [
    ["a page", upload("page.html", "text/html"), /This file type is not supported/],
    ["a drawing", upload("logo.svg", "image/svg+xml"), /This file type is not supported/],
    ["a program", upload("setup.exe", "application/x-msdownload"), /This file type is not supported/],
    ["an archive", upload("all.zip", "application/zip"), /This file type is not supported/],
    ["an old document", upload("old.doc", "application/msword"), /This file type is not supported/],
    ["an empty file", upload("nothing.pdf", "application/pdf", ""), /This file is empty/],
    ["17 MB", upload("large.pdf", "application/pdf", Buffer.alloc(17 * 1024 * 1024)), /larger than 16 MB/],
  ];
  test("what cannot be sent is refused before anything goes out, with the reason", async ({ page }) => {
    const { api, input, tray, field, finish } = await start(page);
    for (const [, file, reason] of refusedHere) {
      await input.setInputFiles(file);
      await expect(tray.locator(".refused")).toContainText(file.name);
      await expect(tray.locator(".refused")).toContainText(reason);
      await expect(tray.getByRole("button", { name: /^Send/ })).toHaveCount(0);
      await tray.getByRole("button", { name: "Close" }).click();
      await expect(field).toBeFocused();
    }
    expect(api.count("POST /uploads")).toBe(0);
    finish();
  });

  test("what the check refuses says why", async ({ page }) => {
    const { api, input, tray, uploads, finish } = await start(page);
    const reasons = {
      FILE_MISMATCH: /not what its name says/,
      FILE_MALFORMED: /damaged/,
      FILE_UNSAFE: /not safe/,
      UNSUPPORTED_FILE_TYPE: /not supported/,
    };
    const names = Object.keys(reasons).map((reason) => {
      const name = `${reason.toLowerCase()}.pdf`;
      api.files.verdicts.set(name, reason);
      return name;
    });
    await input.setInputFiles(names.map(pdf));
    await tray.getByRole("button", { name: "Send 4 files" }).click();
    for (const [reason, text] of Object.entries(reasons)) {
      await expect(uploads.filter({ hasText: `${reason.toLowerCase()}.pdf` })).toContainText(text, { timeout: 15_000 });
    }
    finish();
  });

  test("full storage, and a day's limit, with the time to come back", async ({ page }) => {
    const { api, input, tray, uploads, field, sent, finish } = await start(page);
    api.files.capacity = 0;
    await input.setInputFiles(pdf("brief.pdf"));
    await tray.getByRole("button", { name: "Send 1 file" }).click();
    await expect(uploads).toContainText("File sharing is temporarily unavailable. You can still send text messages.");
    await uploads.getByRole("button", { name: /^Remove/ }).click();
    api.files.capacity = Infinity;
    const handle = api.files.handle.bind(api.files);
    api.files.handle = (route, ...rest) =>
      route === "POST /uploads"
        ? {
            status: 429,
            body: {
              status: 429,
              success: false,
              message: "Please wait before sending another file.",
              payload: { code: "UPLOAD_RATE_LIMITED", retry_after: 7200 },
            },
          }
        : handle(route, ...rest);
    await input.setInputFiles(pdf("brief.pdf"));
    await tray.getByRole("button", { name: "Send 1 file" }).click();
    await expect(uploads).toContainText(/You have sent many files.*You can try again after .*\d:\d\d [AP]M\./);
    const asked = api.count("POST /uploads");
    await uploads.getByRole("button", { name: /^Try again/ }).click();
    await page.waitForTimeout(300);
    expect(api.count("POST /uploads")).toBe(asked);
    await field.fill("Still here");
    await field.press("Enter");
    await expect(sent.filter({ hasText: "Still here" })).toContainText("Sent");
    finish();
  });

  for (const route of ["POST /uploads", "POST /uploads/:id/complete"]) {
    test(`the chat takes nothing now (${route}): the words of the business, no reason, and the draft stays`, async ({
      page,
    }) => {
      const { api, host, input, tray, uploads, unavailable, field, announcer, finish } = await start(page);
      const words = wireFixtures.default.unavailable_message;
      await field.fill("My draft");
      api.refuseNext(route, "CHAT_UNAVAILABLE", 100);
      await input.setInputFiles([pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
      await tray.getByRole("button", { name: "Send 3 files" }).click();
      await expect(unavailable).toContainText(words);
      await expect(announcer).toContainText(words);
      await expect(uploads.locator(".failure")).toHaveText(Array(3).fill("The file was not sent."));
      await expect(host).not.toContainText(/block|temporarily|File sharing/i);
      await expect(field).toBeHidden();
      await expect(host.locator(".composer textarea")).toHaveValue("My draft");
      const asked = api.count(route);
      await page.waitForTimeout(1500);
      expect(api.count(route)).toBe(asked);
      api.refuseNothing();
      await expect(host.getByRole("button", { name: /^Try again/ })).toHaveCount(1);
      await unavailable.getByRole("button").click();
      await expect(field).toHaveValue("My draft");
      await uploads
        .first()
        .getByRole("button", { name: /^Try again/ })
        .click();
      await expect(uploads).toHaveCount(2, { timeout: 15_000 });
      finish();
    });
  }

  test("a picture with too many pixels: the reason fits", async ({ page }) => {
    const { api, input, tray, uploads, finish } = await start(page);
    api.files.verdicts.set("front.jpg", "FILE_TOO_LARGE");
    await input.setInputFiles(photo());
    await tray.getByRole("button", { name: "Send 1 file" }).click();
    await expect(uploads).toContainText("This picture is too large to check. Please send a smaller one.");
    await expect(uploads.getByRole("button", { name: /^Try again/ })).toHaveCount(0);
    finish();
  });

  test("switched off in the middle: what waits stops, what was sent stays, text goes on", async ({ page }) => {
    const { api, input, tray, uploads, attach, sent, field, host, finish } = await start(page);
    await input.setInputFiles(photo());
    await tray.getByRole("button", { name: "Send 1 file" }).click();
    await expect(sent.locator(".picture img")).toBeVisible({ timeout: 15_000 });
    api.files.scannerWorks = false;
    await input.setInputFiles(pdf("late.pdf"));
    await tray.getByRole("button", { name: "Send 1 file" }).click();
    await expect(uploads).toContainText("Checking file…");
    api.business.takesUploads = false;
    api.files.scannerWorks = true;
    await expect(uploads.or(sent.filter({ hasText: "late.pdf" }))).toContainText("File sharing is off", {
      timeout: 20_000,
    });
    // A file that the API refuses tells the chat, which then asks what is possible
    await expect(host.getByRole("button", { name: "Record a voice message" })).toBeHidden({ timeout: 20_000 });
    await attach.click();
    await expect(host.getByRole("menuitem", { name: "Photo, video or file" })).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(sent.locator(".picture img")).toBeVisible();
    await field.fill("Text goes");
    await field.press("Enter");
    await expect(sent.filter({ hasText: "Text goes" })).toContainText("Sent");
    finish();
  });
});

test("a voice note: stop, listen, discard, and send the next one", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright WebKit on Linux has no microphone to offer");
  const { host, field, of, sent, finish } = await start(page);
  const record = host.getByRole("button", { name: "Record a voice message" });
  const recorder = host.locator(".recorder");
  await record.click();
  await expect(recorder).toContainText("Recording");
  await expect(field).toBeHidden();
  await expect(recorder.getByRole("button", { name: "Stop" })).toBeFocused();
  // On a busy machine the recording is shorter than the time beside it
  await expect(recorder.locator(".time")).toHaveText("0:03 / 5:00");
  await page.keyboard.press("Enter");
  const play = recorder.getByRole("button", { name: "Play: Voice message" });
  await expect(play).toBeFocused();
  await page.keyboard.press("Enter");
  // Without a loudspeaker Firefox jumps to the end of its own recordings
  const time = browserName === "firefox" ? /^0:0[1-4]( \/ 0:0[2-4])?$/ : /^0:01 \/ 0:0[2-4]$/;
  await expect(recorder.locator(".time")).toHaveText(time);
  await recorder.getByRole("button", { name: "Discard" }).click();
  await expect(field).toBeFocused();
  expect(of("audio")).toEqual([]);

  await record.click();
  await expect(recorder.locator(".time")).toHaveText("0:01 / 5:00");
  await recorder.getByRole("button", { name: "Stop" }).click();
  await recorder.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => of("audio").length, { timeout: 15_000 }).toBe(1);
  expect(of("audio")[0]).toMatchObject({ audio: { voice: true } });
  await sent.last().getByRole("button", { name: "Play: Voice message" }).click();
  await expect(sent.last().getByRole("button", { name: "Pause: Voice message" })).toBeVisible();
  finish();
});

test("a recording that the Visitor minimises waits as a preview", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright WebKit on Linux has no microphone to offer");
  const { host, close, launcher, finish } = await start(page);
  await host.getByRole("button", { name: "Record a voice message" }).click();
  await expect(host.locator(".recorder .time")).toHaveText("0:01 / 5:00");
  await close.click();
  await expect(launcher).toBeFocused();
  await launcher.click();
  await expect(host.locator(".recorder").getByRole("button", { name: "Send" })).toBeVisible();
  finish();
});

test("no microphone and no location: the chat says why, and text goes on", async ({ page }) => {
  await page.addInitScript(() => {
    const denied = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: denied } });
    Object.defineProperty(window, "MediaRecorder", {
      value: class {
        static isTypeSupported = () => true;
      },
    });
    navigator.geolocation.getCurrentPosition = (_, refuse) =>
      refuse?.({ code: 1, message: "denied" } as GeolocationPositionError);
  });
  const { host, field, attach, sent, finish } = await start(page);
  await host.getByRole("button", { name: "Record a voice message" }).click();
  await expect(host.locator(".problem")).toContainText("The microphone is blocked.");
  await expect(field).toBeFocused();
  await host.getByRole("button", { name: "Close this note" }).click();
  await attach.click();
  await host.getByRole("menuitem", { name: "Location" }).click();
  await expect(host.locator(".problem")).toContainText("Your location is blocked.");
  await field.fill("I am in Surat");
  await field.press("Enter");
  await expect(sent.last()).toContainText("Sent");
  finish();
});

test.describe("a location", () => {
  test.use({ geolocation: { latitude: 28.6129, longitude: 77.2295 }, permissions: ["geolocation"] });

  test("is asked for once, looked at, and sent only when the Visitor confirms", async ({ page }) => {
    const { host, attach, of, sent, field, finish } = await start(page);
    const sheet = host.locator(".location-sheet");
    const share = async () => {
      await attach.click();
      await host.getByRole("menuitem", { name: "Location" }).click();
      await expect(sheet).toContainText("28.6129, 77.2295");
    };
    await share();
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await expect(field).toBeFocused();
    await page.waitForTimeout(200);
    expect(of("location")).toEqual([]);
    await share();
    await sheet.getByRole("textbox", { name: "Name of the place (optional)" }).fill("India Gate");
    await sheet.getByRole("button", { name: "Send location" }).click();
    await expect(sent.last()).toContainText("India Gate");
    await expect.poll(() => of("location").length).toBe(1);
    expect(of("location")[0]).toMatchObject({
      location: { latitude: 28.6129, longitude: 77.2295, name: "India Gate" },
    });
    finish();
  });
});

for (const kind of ["video", "sound"] as const) {
  test(`a ${kind} stops when the chat is minimised`, async ({ page }) => {
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        (window as unknown as { last: HTMLMediaElement }).last = this;
        return play.call(this);
      };
    });
    const { api, received, close } = await start(page);
    api.say(api.lead, kind === "video" ? giveVideo(api) : giveSound(api));
    await received.getByRole("button", { name: /^Play/ }).click();
    const last = () =>
      page.evaluate(() => {
        const { last } = window as unknown as { last?: HTMLMediaElement };
        return last ? { paused: last.paused, moved: last.currentTime > 0.1 } : null;
      });
    await expect.poll(last).toEqual({ paused: false, moved: true });
    await close.click();
    await page.waitForTimeout(300);
    expect((await last())!.paused).toBe(true);
  });
}

test("a recording that goes down with its chat: the Visitor is told, as for files", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright WebKit on Linux has no microphone to offer");
  const { api, host } = await start(page);
  await host.getByRole("button", { name: "Record a voice message" }).click();
  await expect(host.locator(".recorder .time")).toHaveText("0:01 / 5:00");
  await host.getByRole("button", { name: "Stop" }).click();
  await expect(host.locator(".recorder").getByRole("button", { name: "Send" })).toBeVisible();
  api.end(api.lead, "CONVERSATION_EXPIRED");
  await expect(host.locator(".recorder")).toBeHidden();
  await page.waitForTimeout(300);
  await expect(host).toContainText(/(recording|voice (message|note)).*not sent/i, { timeout: 2000 });
});

test("a message behind a photo is not seen until that is closed", async ({ page }) => {
  const { api, received, viewer, finish } = await start(page);
  const isRead = (id: string) => api.lead.receipts.visitor.read === id;
  const photo = api.say(api.lead, givePhoto(api));
  await expect.poll(() => isRead(photo.id)).toBe(true);
  await received.getByRole("button", { name: /^View photo/ }).click();
  await expect(viewer).toBeVisible();
  const hidden = api.say(api.lead, "Are you still there?");
  await expect(received.last()).toHaveText("Are you still there?");
  await page.waitForTimeout(500);
  expect(isRead(hidden.id)).toBe(false);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect.poll(() => isRead(hidden.id)).toBe(true);
  finish();
});

test("a video that this browser cannot play can still be saved", async ({ page }) => {
  const { api, received, finish } = await start(page);
  api.say(api.lead, { type: "video", video: give(api, "video/webm", "no video", { filename: "clip.webm" }) });
  await received.getByRole("button", { name: "Play: Video" }).click();
  const save = received.getByRole("button", { name: "Download clip.webm" });
  await expect(save).toBeVisible();
  await expect(received.locator("video")).toHaveCount(0);
  const download = page.waitForEvent("download");
  await save.click();
  expect((await download).suggestedFilename()).toBe("clip.webm");
  finish();
});

test("news can be heard while a photo covers the chat", async ({ page }) => {
  const { api, received, host, viewer } = await start(page);
  api.say(api.lead, givePhoto(api));
  await received.getByRole("button", { name: /^View photo/ }).click();
  await expect(viewer.locator("img")).toBeVisible();
  api.say(api.lead, "Are you still there?");
  // Once, and in the dialog in front: a screen reader may hear nothing from outside of a modal one
  const line = host.locator("[aria-live=polite] p", { hasText: "Are you still there?" });
  await expect(line).toHaveCount(1);
  const front = viewer.getByRole("dialog", { name: "Photo" });
  await expect(front).toHaveAttribute("aria-modal", "true");
  await expect(front.locator("[aria-live=polite] p", { hasText: "Are you still there?" })).toBeAttached();
  // A screen reader hears nothing from an inert part of the page
  expect(await line.evaluate((element) => element.closest("[inert]") === null)).toBe(true);
});

test.describe("what is offered", () => {
  test("nothing before the first accepted text", async ({ page }) => {
    await visit(page);
    const host = page.locator("es-webchat");
    await host.getByRole("button", { name: /^Ask us, chat with / }).click();
    await expect(host.getByRole("textbox", { name: "Message" })).toBeVisible();
    await host.getByRole("button", { name: "Chat menu" }).click();
    await expect(host.getByRole("menuitem")).toHaveText(["Continue on WhatsApp (opens in a new tab)"]);
    await expect(host.getByRole("button", { name: "Record a voice message" })).toHaveCount(0);
  });

  test("only what the settings allow", async ({ page }) => {
    const settings = { ...wireFixtures.default, features: { file_uploads: false, voice_notes: true, location: false } };
    const { attach, host } = await start(page, { settings });
    await attach.click();
    await expect(host.getByRole("menuitem", { name: "Photo, video or file" })).toHaveCount(0);
    await expect(host.getByRole("menuitem", { name: "Location" })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Record a voice message" })).toHaveCount(0);
  });

  test("no file after the API has switched them off", async ({ page }) => {
    const { api, attach, host, launcher } = await start(page);
    api.business.takesUploads = false;
    await page.reload();
    await launcher.click();
    await attach.click();
    await expect(host.getByRole("menuitem", { name: "Photo, video or file" })).toHaveCount(0);
    await expect(host.getByRole("menuitem", { name: "Location" })).toHaveCount(1);
    await expect(host.getByRole("button", { name: "Record a voice message" })).toHaveCount(0);
  });

  test("a browser that cannot record says so when it is asked", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(window, "MediaRecorder", { value: undefined }));
    const { host } = await start(page);
    await host.getByRole("button", { name: "Record a voice message" }).click();
    await expect(host.locator(".problem")).toContainText("Your browser cannot record voice notes.");
  });
});

test("files that go down with their chat are counted", async ({ page }) => {
  const { api, network, input, tray, uploads, host, field, finish } = await start(page);
  network.storage = new Promise(() => {});
  await input.setInputFiles([pdf("a.pdf"), pdf("b.pdf")]);
  await tray.getByRole("button", { name: "Send 2 files" }).click();
  await expect(uploads).toHaveCount(2);
  api.end(api.lead, "CONVERSATION_REVOKED");
  await expect(host.locator(".unsent")).toContainText("2 files were not sent.");
  await expect(uploads).toHaveCount(0);
  await host.locator(".unsent").getByRole("button", { name: "OK" }).click();
  await expect(host.locator(".unsent")).toBeHidden();
  await expect(field).toBeVisible();
  finish();
});
