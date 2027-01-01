/** What the chat says about files and voice notes, in English. */
import type { FileKind } from "../contract/limits";
import type { VoiceRefusal } from "./voice";

const PROBLEMS: Record<string, string> = {
  TOO_MANY_FILES: "You can send up to 5 files at a time.",
  UNSUPPORTED_FILE_TYPE:
    "This file type is not supported. You can send images, videos, audio, PDF, Word, Excel, PowerPoint, TXT and CSV files.",
  FILE_TOO_LARGE: "This file is larger than 16 MB.",
  EMPTY_FILE: "This file is empty.",
  CAPTION_TOO_LONG: "The caption is longer than 1,024 characters.",
  CAPTION_NOT_ALLOWED: "Audio files are sent without a caption.",
  FILE_MISMATCH: "This file is not what its name says. Please send it in its original format.",
  FILE_MALFORMED: "This file is damaged and could not be opened.",
  FILE_ENCRYPTED:
    "This file is protected with a password, so it could not be checked. Please send a copy without a password, or its content as text.",
  FILE_UNSAFE: "This file is not safe, so it was not sent.",
  PROCESSING_FAILED: "This file could not be checked. Please try again.",
  UPLOADS_DISABLED: "File sharing is off. You can still send text messages.",
  UPLOAD_UNAVAILABLE: "File sharing is temporarily unavailable. You can still send text messages.",
  UPLOAD_RATE_LIMITED: "You have sent many files. Please wait before you send another one.",
  // Why is not for the Visitor. The chat shows what the business says about it
  CHAT_UNAVAILABLE: "The file was not sent.",
  NETWORK: "The file was not sent. Check your connection and try again.",
};

/**
 * Explains why a file was refused or failed.
 *
 * @param code a `Refusal` or the `failure` of an upload
 * @param checked what the API was given to check. Of a picture it also limits the width, the height and the frames
 */
export const uploadProblem = (code: string, checked?: FileKind): string =>
  code === "FILE_TOO_LARGE" && checked === "image"
    ? "This picture is too large to check. Please send a smaller one."
    : (PROBLEMS[code] ?? "The file was not sent. Please try again.");

const VOICE_PROBLEMS: Record<VoiceRefusal, string> = {
  denied: "The microphone is blocked. Allow it for this website in your browser, or type your message.",
  "no-microphone": "No microphone was found. You can type your message.",
  unsupported: "Your browser cannot record voice notes. You can type your message.",
  disabled: "Voice notes are not available now. You can type your message.",
  failed: "The recording did not work. Please try again, or type your message.",
};

export const voiceProblem = (reason: VoiceRefusal): string => VOICE_PROBLEMS[reason];

export const MEDIA_TEXT = {
  waiting: "Waiting",
  uploading: "Uploading",
  checking: "Checking file…",
  unsent: (count: number) => (count === 1 ? "1 file was not sent" : `${count} files were not sent`),
  fileUnavailable: "This attachment is no longer available",
  fileFailed: "This attachment could not be loaded. Please try again.",
};
