import type { WebchatApi } from "./api";
import { isWebchatError } from "./api";
import type { Context, Outgoing } from "./contract";

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export type MediaKind = "image" | "video" | "audio" | "document";
interface Format {
  kind: MediaKind;
  mime: string;
  alternates?: string[];
}
const FORMATS: Record<string, Format> = {
  jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" },
  png: { kind: "image", mime: "image/png" },
  webp: { kind: "image", mime: "image/webp" },
  gif: { kind: "image", mime: "image/gif" },
  heic: { kind: "image", mime: "image/heic" },
  heif: { kind: "image", mime: "image/heif" },
  mp4: { kind: "video", mime: "video/mp4" },
  mov: { kind: "video", mime: "video/quicktime" },
  webm: { kind: "video", mime: "video/webm", alternates: ["audio/webm"] },
  mp3: { kind: "audio", mime: "audio/mpeg", alternates: ["audio/mp3"] },
  aac: { kind: "audio", mime: "audio/aac" },
  m4a: { kind: "audio", mime: "audio/mp4", alternates: ["audio/x-m4a"] },
  ogg: { kind: "audio", mime: "audio/ogg", alternates: ["application/ogg"] },
  wav: { kind: "audio", mime: "audio/wav", alternates: ["audio/x-wav"] },
  pdf: { kind: "document", mime: "application/pdf" },
  docx: { kind: "document", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xlsx: { kind: "document", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  pptx: { kind: "document", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  txt: { kind: "document", mime: "text/plain" },
  csv: { kind: "document", mime: "text/csv", alternates: ["application/vnd.ms-excel"] },
};
export function classifyFile(file: Pick<File, "name" | "type" | "size">): { kind: MediaKind; mime: string } | null {
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) return null;
  const entry = FORMATS[file.name.toLowerCase().split(".").pop() ?? ""];
  if (!entry) return null;
  const declared = file.type.toLowerCase().split(";")[0] ?? "";
  if (
    declared &&
    declared !== "application/octet-stream" &&
    declared !== entry.mime &&
    !entry.alternates?.includes(declared)
  )
    return null;
  if (entry.mime === "video/webm" && declared === "audio/webm") return { kind: "audio", mime: declared };
  return { kind: entry.kind, mime: entry.mime };
}
export interface Grant {
  upload_id: string;
  upload_url: string;
  method: "PUT";
  required_headers: Record<string, string>;
  expires_in: number;
}
interface UploadState {
  upload_id: string;
  state: "pending" | "processing" | "ready" | "rejected" | "failed" | "cancelled" | "expired";
  media_id?: string;
}
export interface UploadTask {
  id: string;
  file?: File;
  filename: string;
  size: number;
  kind: MediaKind;
  mime: string;
  caption: string;
  frozenCaption?: string;
  outgoing?: Outgoing;
  voice: boolean;
  state: "selected" | "queued" | "uploading" | "checking" | "sending" | "done" | "failed" | "cancelled";
  progress: number;
  error?: string;
  uploadId?: string;
  transferred?: boolean;
  mediaId?: string;
  messageId: string;
  context?: Context;
  owner?: string;
  terminal?: boolean;
  abort?: () => void;
}
interface Options {
  api: WebchatApi;
  win: Window;
  secret: () => string | null;
  enabled: () => boolean;
  send: (body: Outgoing, owner: string) => Promise<unknown>;
  context: () => Context;
  change: () => void;
  wait?: (ms: number) => Promise<void>;
  transfer?: (
    grant: Grant,
    file: File,
    progress: (n: number) => void,
    abort: (fn: () => void) => void,
  ) => Promise<void>;
}
export const createId = (win: Window, prefix: string) => prefix + win.crypto.randomUUID();

/** Never carries Visitor authentication to a storage grant. Backend owns authorization, signature and scanner checks. */
export function putGrant(
  grant: Grant,
  file: File,
  progress: (n: number) => void,
  abort: (fn: () => void) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (grant.method !== "PUT" || new URL(grant.upload_url).protocol !== "https:") {
      reject(new Error("Invalid write grant"));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", grant.upload_url, true);
    xhr.withCredentials = false;
    xhr.timeout = 120000;
    for (const [key, value] of Object.entries(grant.required_headers)) {
      if (["authorization", "x-widget-key", "cookie"].includes(key.toLowerCase())) {
        reject(new Error("Unsafe write grant"));
        return;
      }
      xhr.setRequestHeader(key, value);
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) progress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Upload failed")));
    xhr.onerror = xhr.ontimeout = xhr.onabort = () => reject(new Error("Upload interrupted"));
    abort(() => xhr.abort());
    xhr.send(file);
  });
}

export class UploadQueue {
  tasks: UploadTask[] = [];
  private running = 0;
  constructor(private readonly opts: Options) {}
  add(files: File[], voice = false): string | null {
    if (!this.opts.enabled() || !this.opts.secret()) return "Send a text message to start file sharing.";
    if (files.length > 5) return "Select up to five files at a time.";
    let rejected = false;
    for (const file of files) {
      const format = classifyFile(file);
      if (!format) {
        rejected = true;
        continue;
      }
      this.tasks.push({
        id: createId(this.opts.win, "upl_"),
        file,
        filename: file.name,
        size: file.size,
        ...format,
        caption: "",
        voice,
        state: "selected",
        progress: 0,
        messageId: createId(this.opts.win, "cmsg_"),
      });
    }
    this.opts.change();
    return rejected ? "Some files are not supported or exceed 16 MB." : null;
  }
  addVoice(file: File): string | null {
    const first = this.tasks.length;
    const error = this.add([file], true);
    const voice = this.tasks[first];
    if (!error && voice) this.start(voice);
    return error;
  }
  start(task: UploadTask) {
    if (!this.opts.enabled() || !this.opts.secret() || !["selected", "failed"].includes(task.state) || task.terminal)
      return;
    if (task.caption.length > 1024 && task.frozenCaption === undefined) {
      task.error = "Caption must be 1024 characters or fewer.";
      this.opts.change();
      return;
    }
    task.frozenCaption ??= task.caption;
    task.state = "queued";
    task.error = undefined;
    task.owner ??= this.opts.secret()!;
    task.context ??= this.opts.context();
    this.opts.change();
    this.pump();
  }
  startAll() {
    this.tasks.filter((t) => t.state === "selected").forEach((t) => this.start(t));
  }
  cancel(task: UploadTask) {
    if (task.state === "done" || task.state === "cancelled") return;
    task.state = "cancelled";
    task.abort?.();
    task.abort = undefined;
    task.file = undefined;
    this.tasks = this.tasks.filter((t) => t !== task);
    this.opts.change();
    if (task.uploadId && task.owner)
      void this.opts.api.json("/uploads/" + encodeURIComponent(task.uploadId), "DELETE", task.owner).catch(() => {});
  }
  clear() {
    this.tasks.forEach((t) => this.cancel(t));
    this.tasks = [];
    this.opts.change();
  }
  suspend() {
    this.tasks.filter((t) => !["done", "cancelled"].includes(t.state)).forEach((t) => this.cancel(t));
  }
  private valid(task: UploadTask) {
    return task.state !== "cancelled" && this.opts.enabled() && task.owner === this.opts.secret();
  }
  private pump() {
    while (this.running < 2) {
      const task = this.tasks.find((t) => t.state === "queued");
      if (!task) return;
      this.running++;
      void this.run(task).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }
  private async run(task: UploadTask) {
    const api = this.opts.api,
      secret = task.owner!;
    if (!this.valid(task)) {
      this.cancel(task);
      return;
    }
    try {
      if (!task.mediaId) {
        if (!task.transferred) {
          task.state = "uploading";
          this.opts.change();
          const grant = await api.json<Grant>("/uploads", "POST", secret, {
            client_upload_id: task.id,
            filename: task.filename,
            content_type: task.mime,
            size: task.size,
          });
          task.uploadId = grant.upload_id;
          if (!this.valid(task)) {
            void api.json("/uploads/" + encodeURIComponent(grant.upload_id), "DELETE", secret).catch(() => {});
            return;
          }
          if (!task.file) throw new Error("File bytes are no longer available.");
          await (this.opts.transfer ?? putGrant)(
            grant,
            task.file,
            (n) => {
              task.progress = n;
              this.opts.change();
            },
            (abort) => {
              task.abort = abort;
            },
          );
          task.abort = undefined;
          task.transferred = true;
          task.file = undefined;
        }
        if (!this.valid(task)) {
          this.cancel(task);
          return;
        }
        task.state = "checking";
        this.opts.change();
        if (!task.uploadId) throw new Error("Upload grant missing");
        const path = "/uploads/" + encodeURIComponent(task.uploadId);
        let state = await api.json<UploadState>(path + "/complete", "POST", secret);
        for (let n = 0; n < 60 && ["pending", "processing"].includes(state.state); n++) {
          await (this.opts.wait ?? ((ms) => new Promise((resolve) => this.opts.win.setTimeout(resolve, ms))))(1000);
          if (!this.valid(task)) {
            this.cancel(task);
            return;
          }
          state = await api.json<UploadState>(path, "GET", secret);
        }
        if (state.state !== "ready" || !state.media_id) {
          task.terminal = ["rejected", "cancelled", "expired", "failed"].includes(state.state);
          throw new Error(
            state.state === "rejected"
              ? "This file could not be verified. Use another approved file."
              : "File checking has not completed. Try again.",
          );
        }
        task.mediaId = state.media_id;
      }
      if (!this.valid(task)) {
        this.cancel(task);
        return;
      }
      const media: Record<string, unknown> = { id: task.mediaId };
      if (task.kind === "audio") media.voice = task.voice;
      if (task.kind === "document") media.filename = task.filename;
      if (["image", "video", "document"].includes(task.kind) && task.frozenCaption?.trim())
        media.caption = task.frozenCaption;
      task.outgoing ??= {
        client_message_id: task.messageId,
        type: task.kind,
        [task.kind]: media,
        context: task.context,
      };
      task.state = "sending";
      this.opts.change();
      await this.opts.send(task.outgoing, secret);
      if (this.valid(task)) {
        task.state = "done";
        task.progress = 100;
        task.file = undefined;
        this.tasks = this.tasks.filter((t) => t !== task);
        this.opts.change();
      }
    } catch (error) {
      if (task.state === "cancelled") return;
      if (!this.valid(task)) {
        this.cancel(task);
        return;
      }
      task.state = "failed";
      task.terminal ||= isWebchatError(error) && ["MESSAGE_ID_CONFLICT", "WIDGET_UPDATE_REQUIRED"].includes(error.code);
      task.abort = undefined;
      if (task.terminal) task.file = undefined;
      task.error =
        isWebchatError(error) && ["UPLOADS_DISABLED", "UPLOAD_UNAVAILABLE"].includes(error.code)
          ? "File sharing is temporarily unavailable. You can still send text messages."
          : isWebchatError(error)
            ? "File sharing failed. Try again."
            : error instanceof Error
              ? error.message
              : "File sharing failed. Try again.";
      this.opts.change();
    }
  }
}
