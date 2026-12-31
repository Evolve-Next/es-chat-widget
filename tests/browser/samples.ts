/** Files to send and to receive in browser tests: made with ffmpeg from drawn pictures and a tone. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { FakeApi } from "../webchat/fake-api.ts";

const path = (name: string) => fileURLToPath(new URL(`samples/${name}`, import.meta.url));
export const bytes = (name: string) => readFileSync(path(name));

/** For a file input. */
export const upload = (name: string, mimeType: string, buffer: Buffer | string = name) => ({
  name,
  mimeType,
  buffer: Buffer.from(buffer),
});
export const photo = (name = "front.jpg") => upload(name, "image/jpeg", bytes("photo.jpg"));
export const pdf = (name: string) => upload(name, "application/pdf", "%PDF-1.4");

/** The business sends a file with these bytes. @returns the fields of its message */
export const give = (api: FakeApi, type: string, content: Buffer | string, more: Record<string, unknown> = {}) => ({
  id: api.files.give(api.lead, type, Buffer.from(content).toString("latin1")),
  mime_type: type,
  size: Buffer.from(content).length,
  ...more,
});
export const givePhoto = (api: FakeApi, more: Record<string, unknown> = {}) => ({
  type: "image",
  image: give(api, "image/jpeg", bytes("photo.jpg"), {
    filename: "front.jpg",
    width: 640,
    height: 480,
    preview_id: give(api, "image/jpeg", bytes("small.jpg")).id,
    ...more,
  }),
});
export const giveVideo = (api: FakeApi, more: Record<string, unknown> = {}) => ({
  type: "video",
  video: give(api, "video/webm", bytes("clip.webm"), {
    duration_seconds: 3,
    width: 320,
    height: 180,
    preview_id: give(api, "image/jpeg", bytes("small.jpg")).id,
    ...more,
  }),
});
export const giveSound = (api: FakeApi, more: Record<string, unknown> = {}) => ({
  type: "audio",
  audio: give(api, "audio/wav", bytes("sound.wav"), { duration_seconds: 6, voice: false, ...more }),
});
/** A silent sound, for a test in which it must not end by itself. */
export const silence = (seconds: number) => {
  const rate = 8000;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + rate * seconds, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36);
  header.writeUInt32LE(rate * seconds, 40);
  return Buffer.concat([header, Buffer.alloc(rate * seconds, 128)]);
};
export const giveDocument = (api: FakeApi, more: Record<string, unknown> = {}) => ({
  type: "document",
  document: give(api, "application/pdf", "%PDF-1.4 brief", { filename: "brief.pdf", ...more }),
});

const options = (titles: string[]) => titles.map((title) => ({ id: `opt_${title.toLowerCase()}_1`, title }));
const ask = (type: string, body: string, action: unknown) => ({
  type: "interactive",
  interactive: { type, body: { text: body }, action },
});
const WEEKDAY = new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" });
/** The four ways to ask for an answer. */
export const PROMPTS = {
  buttons: ask("button", "Choose a plan", {
    buttons: options(["Pro", "Basic", "Trial"]).map((reply) => ({ type: "reply", reply })),
  }),
  list: ask("list", "Which department?", {
    button: "Departments",
    sections: [
      {
        title: "Before you buy",
        rows: [{ id: "opt_sales_1", title: "Sales", description: "Plans and pricing" }, ...options(["Demo"])],
      },
      { title: "After you bought", rows: options(["Support", "Returns"]) },
    ],
  }),
  // The API writes the weekday too, and the business chooses the form of the date
  date: ask("date_picker", "When may we call you?", {
    time_zone: "Asia/Kolkata",
    dates: ["2027-01-07", "2027-01-08", "2027-01-15", "2027-02-01"].map((date) => ({
      id: `opt_${date.replaceAll("-", "")}`,
      title: `${WEEKDAY.format(new Date(date))} - ${date.split("-").reverse().join("/")}`,
      date,
    })),
  }),
  csat: ask("csat", "How was your experience?", { options: options(["Bad", "Poor", "Fair", "Good", "Excellent"]) }),
};
export const LINK = ask("cta_url", "Explore plans", {
  name: "cta_url",
  parameters: { display_text: "View plans", url: "https://example.com/plans" },
});
export const PLACE = {
  type: "location",
  location: { latitude: 28.6129, longitude: 77.2295, name: "India Gate", address: "New Delhi" },
};

/** A microphone that beeps, and a Visitor who always allows it. Playwright WebKit on Linux has none to offer. */
export const microphoneOptions = (browserName: string) =>
  browserName === "chromium"
    ? { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }
    : browserName === "firefox"
      ? { firefoxUserPrefs: { "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true } }
      : {};
