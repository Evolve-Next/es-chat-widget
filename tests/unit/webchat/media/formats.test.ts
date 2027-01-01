import { describe, expect, it } from "vitest";

import settings from "../../../../contract/webchat/v1/fixtures/visitor/settings.json";
import uploads from "../../../../contract/webchat/v1/fixtures/visitor/upload.requests.json";
import limits from "../../../../contract/webchat/v1/limits.json";
import { readFeatures } from "../../../../src/webchat/contract/features";
import { FORMATS, LIMITS } from "../../../../src/webchat/contract/limits";
import { checkFiles, safeFileName } from "../../../../src/webchat/media/formats";

const file = (name: string, type = "", size = 10) => {
  const made = new File(["x"], name, { type });
  Object.defineProperty(made, "size", { value: size });
  return made;
};
const check = (...files: File[]) => checkFiles(files.map((one) => ({ file: one })));

describe("the limits", () => {
  it("are those of the pinned contract", () => {
    expect(LIMITS).toEqual({
      caption: limits.caption,
      fileBytes: limits.file_bytes,
      filesPerSelection: limits.files_per_selection,
      simultaneousUploads: limits.simultaneous_uploads,
      voiceNoteSeconds: limits.voice_note_seconds,
    });
    const types = (kind: string) => [...new Set(FORMATS.filter((one) => one.kind === kind).map(({ type }) => type))];
    expect(types("document").sort()).toEqual([...limits.mime_document].sort());
    expect(types("image").sort()).toEqual([...limits.mime_image].sort());
    expect(types("video").sort()).toEqual([...limits.mime_video].sort());
    expect(types("audio").sort()).toEqual([...limits.mime_audio].sort());
  });
});

describe("which features the business allows", () => {
  it.each(Object.entries(settings))("pinned settings %s", (_, { payload }) => {
    const { file_uploads: uploads, voice_notes: voice, location } = payload.features;
    expect(readFeatures(payload)).toEqual({ uploads, voice, location });
  });

  it.each([null, {}, { features: null }, { features: { file_uploads: "true", voice_notes: 1 } }])(
    "none unless the API says exactly true: %j",
    (payload) => expect(readFeatures(payload)).toEqual({ uploads: false, voice: false, location: false }),
  );
});

describe("checking a selection", () => {
  it.each([
    ["photo.JPG", "image/jpeg", "image", "image/jpeg"],
    ["photo.heic", "", "image", "image/heic"],
    ["scan.pdf", "application/pdf", "document", "application/pdf"],
    // Windows with Excel, and browsers that do not know the type
    ["data.csv", "application/vnd.ms-excel", "document", "text/csv"],
    ["notes.txt", "", "document", "text/plain"],
    ["clip.mov", "video/quicktime", "video", "video/quicktime"],
    ["song.mp3", "audio/mp3", "audio", "audio/mpeg"],
    ["memo.m4a", "audio/x-m4a", "audio", "audio/x-m4a"],
    ["memo.m4a", "", "audio", "audio/mp4"],
    ["memo.webm", "audio/webm;codecs=opus", "audio", "audio/webm"],
    ["clip.webm", "video/webm", "video", "video/webm"],
  ])("accepts %s (%s) as %s", (name, declared, kind, type) => {
    expect(check(file(name, declared))).toMatchObject({ accepted: [{ name, kind, type }], refused: [] });
  });

  it("names a file after its type when it came without an ending, as from some phones", () => {
    expect(check(file("1000004711", "image/png")).accepted).toMatchObject([{ name: "1000004711.png", kind: "image" }]);
  });

  it.each([
    "page.html",
    "logo.svg",
    "old.doc",
    "macro.docm",
    "archive.zip",
    "setup.exe",
    "photo.jpg.exe",
    "README",
    ".pdf.",
  ])("refuses %s", (name) => {
    expect(check(file(name, name.endsWith("svg") ? "image/svg+xml" : ""))).toEqual({
      accepted: [],
      refused: [{ name, reason: "UNSUPPORTED_FILE_TYPE" }],
    });
  });

  it("allows 16 MB and not one byte more, and no empty file", () => {
    const { at_size_limit: atLimit } = uploads;
    expect(check(file(atLimit.filename, "", atLimit.size)).refused).toEqual([]);
    expect(check(file("a.pdf", "", atLimit.size + 1)).refused).toEqual([{ name: "a.pdf", reason: "FILE_TOO_LARGE" }]);
    expect(check(file("a.pdf", "", 0)).refused).toEqual([{ name: "a.pdf", reason: "EMPTY_FILE" }]);
  });

  it("refuses the sixth file; a file that is refused anyway takes no place", () => {
    const names = ["1.pdf", "2.pdf", "bad.exe", "3.pdf", "4.pdf", "5.pdf", "6.pdf"];
    const { accepted, refused } = check(...names.map((name) => file(name)));
    expect(accepted.map(({ name }) => name)).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf", "5.pdf"]);
    expect(refused).toEqual([
      { name: "bad.exe", reason: "UNSUPPORTED_FILE_TYPE" },
      { name: "6.pdf", reason: "TOO_MANY_FILES" },
    ]);
  });

  it("counts a caption in characters and never cuts it", () => {
    const caption = (text: string, name = "a.jpg") => checkFiles([{ file: file(name), caption: text }]);
    expect(caption("👍".repeat(1024)).accepted[0]!.caption).toBe("👍".repeat(1024));
    expect(caption("x".repeat(1025)).refused).toEqual([{ name: "a.jpg", reason: "CAPTION_TOO_LONG" }]);
    expect(caption("  ").accepted[0]!.caption).toBe("");
    // The contract has no caption for audio
    expect(caption("Listen", "a.mp3").refused).toEqual([{ name: "a.mp3", reason: "CAPTION_NOT_ALLOWED" }]);
  });

  it("keeps a long name within the 255 characters of the contract, with its ending", () => {
    const { name } = check(file(`${"é".repeat(300)}.pdf`)).accepted[0]!;
    expect([...name]).toHaveLength(255);
    expect(name.endsWith("é.pdf")).toBe(true);
  });
});

describe("a file name to show and to save", () => {
  it.each([
    ["brief.pdf", "application/pdf", "brief.pdf"],
    ["../../etc/passwd.txt", "text/plain", "_.._etc_passwd.txt"],
    ["C:\\temp\\a<b>.pdf", "application/pdf", "C_temp_a_b_.pdf"],
    // Shows as "invoicefdp.exe" backwards in some places
    ["invoice\u202Eexe.pdf", "application/pdf", "invoiceexe.pdf"],
    ["a\u0000b\nc.pdf", "application/pdf", "abc.pdf"],
    // The ending says what the computer does with it
    ["invoice.html", "application/pdf", "invoice.html.pdf"],
    ["photo.svg", null, "photo.svg.bin"],
    ["photo.heic", "image/jpeg", "photo.heic"],
    ["report", "application/pdf", "report.pdf"],
    [null, "image/jpeg", "file.jpg"],
    ["   ", null, "file.bin"],
    [".pdf", "application/pdf", "file.pdf"],
    ["مرحبا.pdf", "application/pdf", "مرحبا.pdf"],
  ])("%j of type %s: %s", (filename, type, expected) => {
    expect(safeFileName(filename, type)).toBe(expected);
  });
});
