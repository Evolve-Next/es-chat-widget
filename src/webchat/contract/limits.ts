/** What `limits.json` of the pinned contract says about files. A test compares the two. */
export const LIMITS = {
  /** Unicode code points. */
  caption: 1024,
  fileBytes: 16 * 1024 * 1024,
  filesPerSelection: 5,
  simultaneousUploads: 2,
  voiceNoteSeconds: 300,
} as const;

export type FileKind = "image" | "video" | "audio" | "document";

export interface Format {
  ending: string;
  kind: FileKind;
  type: string;
}

const OFFICE = "application/vnd.openxmlformats-officedocument.";

/** Every allowed format. Where an ending or a type has several, the first one is meant unless something says otherwise. */
export const FORMATS: Format[] = (
  [
    ["pdf", "document", "application/pdf"],
    ["docx", "document", `${OFFICE}wordprocessingml.document`],
    ["xlsx", "document", `${OFFICE}spreadsheetml.sheet`],
    ["pptx", "document", `${OFFICE}presentationml.presentation`],
    ["txt", "document", "text/plain"],
    ["csv", "document", "text/csv"],
    ["jpg", "image", "image/jpeg"],
    ["jpeg", "image", "image/jpeg"],
    ["png", "image", "image/png"],
    ["webp", "image", "image/webp"],
    ["gif", "image", "image/gif"],
    ["heic", "image", "image/heic"],
    ["heif", "image", "image/heif"],
    ["mp4", "video", "video/mp4"],
    ["mov", "video", "video/quicktime"],
    ["webm", "video", "video/webm"],
    ["mp3", "audio", "audio/mpeg"],
    ["aac", "audio", "audio/aac"],
    ["m4a", "audio", "audio/mp4"],
    ["m4a", "audio", "audio/x-m4a"],
    ["ogg", "audio", "audio/ogg"],
    ["wav", "audio", "audio/wav"],
    ["webm", "audio", "audio/webm"],
  ] as const
).map(([ending, kind, type]) => ({ ending, kind, type }));
