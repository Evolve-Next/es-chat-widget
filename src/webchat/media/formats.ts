import type { FileKind, Format } from "../contract/limits";
import { FORMATS, LIMITS } from "../contract/limits";

/** A file as the Visitor picked it. */
export interface Attachment {
  file: File;
  caption?: string;
}

/** A file that may be uploaded. */
export interface CheckedFile {
  file: Blob;
  /** As the API gets it: with an ending, at most 255 characters. */
  name: string;
  kind: FileKind;
  type: string;
  /** Empty: none. */
  caption: string;
}

export type Refusal =
  | "TOO_MANY_FILES"
  | "UNSUPPORTED_FILE_TYPE"
  | "FILE_TOO_LARGE"
  | "EMPTY_FILE"
  | "CAPTION_TOO_LONG"
  | "CAPTION_NOT_ALLOWED";

export interface Checked<Reason = Refusal> {
  accepted: CheckedFile[];
  /** Files that cannot go, by the name that the Visitor knows. */
  refused: { name: string; reason: Reason }[];
}

const NAME_LENGTH = 255;

/** `audio/webm;codecs=opus` is `audio/webm`. */
export const plainType = (type: string | null | undefined): string => (type ?? "").split(";")[0]!.trim().toLowerCase();

const endingOf = (name: string): string => /[^.]\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

const shortened = (name: string, length: number): string => {
  const characters = [...name];
  if (characters.length <= length) return name;
  const ending = [...`.${endingOf(name)}`];
  return [...characters.slice(0, length - ending.length), ...ending].join("");
};

/** The browser's word only decides between the formats of one ending: it often knows no type, or a wrong one. */
const formatOf = (name: string, declared: string): Format | undefined => {
  const ending = endingOf(name);
  const known = FORMATS.filter((format) => (ending ? format.ending === ending : format.type === declared));
  return known.find(({ type }) => type === declared) ?? known[0];
};

const reasonAgainst = ({ file }: Attachment, format: Format | undefined, caption: string): Refusal | null => {
  if (!format) return "UNSUPPORTED_FILE_TYPE";
  if (file.size > LIMITS.fileBytes) return "FILE_TOO_LARGE";
  if (!file.size) return "EMPTY_FILE";
  if (caption && format.kind === "audio") return "CAPTION_NOT_ALLOWED";
  return [...caption].length > LIMITS.caption ? "CAPTION_TOO_LONG" : null;
};

/**
 * Sorts one selection into what can be uploaded and what cannot, and why. The API checks the content itself: this only
 * spares the Visitor the wait for a file that it would refuse.
 */
export const checkFiles = (selection: Attachment[]): Checked => {
  const result: Checked = { accepted: [], refused: [] };
  for (const attachment of selection) {
    const { file } = attachment;
    const caption = attachment.caption?.trim() ?? "";
    const format = formatOf(file.name, plainType(file.type));
    const reason =
      reasonAgainst(attachment, format, caption) ??
      (result.accepted.length >= LIMITS.filesPerSelection ? "TOO_MANY_FILES" : null);
    if (reason || !format) {
      result.refused.push({ name: file.name, reason: reason ?? "UNSUPPORTED_FILE_TYPE" });
      continue;
    }
    const name = endingOf(file.name) ? file.name : `${file.name || "file"}.${format.ending}`;
    result.accepted.push({ file, name: shortened(name, NAME_LENGTH), kind: format.kind, type: format.type, caption });
  }
  return result;
};

/** Control characters, and marks that turn the direction of text around: they can hide the real ending of a name. */
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const NOT_IN_NAMES = /[/\\:*?"<>|]+/g;

/**
 * The name of a received file, safe to show and to save under. It always has the ending of an allowed format, so a
 * computer never opens it as a program or a page.
 */
export const safeFileName = (filename: string | null, mimeType: string | null): string => {
  const type = plainType(mimeType);
  let name = (filename ?? "").replace(INVISIBLE, "").replace(NOT_IN_NAMES, "_").trim();
  // A name of nothing but an ending
  if (/^\.[^.]*$/.test(name)) name = "";
  // Would be a hidden file
  name = name.replace(/^\.+/, "");
  const isKnown = FORMATS.some(({ ending }) => ending === endingOf(name));
  if (!isKnown) name = `${name || "file"}.${FORMATS.find((format) => format.type === type)?.ending ?? "bin"}`;
  return shortened(name, NAME_LENGTH);
};
