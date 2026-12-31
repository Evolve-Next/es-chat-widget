/** The file side of the API in memory (`fake-api.ts`), and the storage that browsers write to directly. */
import type { ApiAnswer, FakeLead } from "./fake-api.ts";

type Json = Record<string, unknown>;

export interface FakeUpload {
  id: string;
  clientId: string;
  request: string;
  lead: FakeLead;
  name: string;
  type: string;
  size: number;
  url: string;
  headers: Record<string, string>;
  state: "pending" | "processing" | "ready" | "rejected" | "failed" | "cancelled" | "expired";
  reason?: string;
  grantedAt: number;
  /** The storage has the file. */
  isStored: boolean;
  completedAt: number;
  mediaId: string;
  isAttached: boolean;
  /** The bytes, for a test that looks at them. */
  content?: string;
}

interface StoredFile {
  lead: FakeLead;
  type: string;
  content: string;
}

const GRANT_MS = 600_000;
/** A file that no message takes goes after this time. */
const KEPT_MS = 24 * 60 * 60_000;

export class FakeFiles {
  uploads: FakeUpload[] = [];
  /** Bytes that the business has left. */
  capacity = Infinity;
  /** How long a check takes. */
  scanMs = 1500;
  scannerWorks = true;
  /** Files are not handed out for now. */
  isSuspended = false;
  /** What the check says about a file, by its name: a reason of the contract. Without an entry it is fine. */
  verdicts = new Map<string, string>();
  /** Attempts per minute that are allowed. */
  attemptsPerMinute = 10;
  /** Requests for a third simultaneous upload. */
  overbooked = 0;
  /** The storage takes an object once: a repeated write gets 412. */
  isWriteOnce = false;

  #now: () => number;
  #violations: string[];
  #files = new Map<string, StoredFile>();
  #attempts: number[] = [];
  #ids = 0;

  constructor(now: () => number, violations: string[]) {
    this.#now = now;
    this.#violations = violations;
  }

  /** @returns an answer, the code of a refusal, or null for a route that is none of these */
  handle(
    route: string,
    lead: FakeLead,
    id: string,
    body: Json,
  ): ApiAnswer | Pick<StoredFile, "type" | "content"> | string | null {
    if (route === "GET /files/:id") {
      if (this.isSuspended) return "UPLOAD_UNAVAILABLE";
      const file = this.#files.get(id);
      return file?.lead === lead ? { type: file.type, content: file.content } : "FILE_NOT_FOUND";
    }
    if (route === "POST /uploads") return this.#reserve(lead, body);
    if (!route.includes("/uploads/:id")) return null;
    const upload = this.uploads.find((candidate) => candidate.id === id && candidate.lead === lead);
    if (!upload) return "FILE_NOT_FOUND";
    this.#update(upload);
    if (route === "POST /uploads/:id/complete") {
      if (!lead.business.takesUploads) return "UPLOADS_DISABLED";
      if (upload.state === "pending" && upload.isStored) {
        upload.state = "processing";
        upload.completedAt = this.#now();
      }
      return this.#answer(202, upload);
    }
    if (route === "DELETE /uploads/:id" && !upload.isAttached && this.isOpen(upload)) upload.state = "cancelled";
    return this.#answer(200, upload);
  }

  /** A browser writes to `url`. @returns the HTTP status */
  put(url: string, headers: Record<string, string>, size: number, content?: string): number {
    const upload = this.uploads.find((candidate) => candidate.url === url);
    if (!upload) {
      this.#violations.push(`PUT ${url}: unknown address`);
      return 404;
    }
    if (JSON.stringify(headers) !== JSON.stringify(upload.headers)) {
      this.#violations.push(`PUT ${url}: headers ${JSON.stringify(headers)}`);
    }
    if (this.#now() > upload.grantedAt + GRANT_MS) return 403;
    if (size > upload.size) return 400;
    if (this.isWriteOnce && upload.isStored) return 412;
    upload.isStored = true;
    if (content !== undefined) upload.content = content;
    return 200;
  }

  /** @returns the media object of the message, or the code of the refusal */
  attach(lead: FakeLead, content: Json): Json | string {
    const upload = this.uploads.find((candidate) => candidate.mediaId === content.id && candidate.lead === lead);
    if (!lead.business.takesUploads) return "UPLOADS_DISABLED";
    if (upload) this.#update(upload);
    if (upload?.state !== "ready" || upload.isAttached) return "FILE_NOT_FOUND";
    upload.isAttached = true;
    this.#files.set(upload.mediaId, { lead, type: upload.type, content: upload.content ?? upload.name });
    return { ...content, mime_type: upload.type, filename: upload.name, size: upload.size };
  }

  /** The business sends a file. @returns its ID */
  give(lead: FakeLead, type: string, content: string): string {
    const id = `media_b${String(++this.#ids).padStart(4, "0")}`;
    this.#files.set(id, { lead, type, content });
    return id;
  }

  remove(id: string): void {
    this.#files.delete(id);
  }

  /** The conversation ended for the browser: what was not sent goes. */
  revoke(lead: FakeLead): void {
    for (const upload of this.uploads) {
      if (upload.lead === lead && !upload.isAttached && this.isOpen(upload)) upload.state = "cancelled";
    }
  }

  /** Still takes up space, although no message has it. */
  get reserved(): FakeUpload[] {
    for (const upload of this.uploads) this.#update(upload);
    return this.uploads.filter((upload) => !upload.isAttached && this.isOpen(upload));
  }

  isOpen({ state }: FakeUpload): boolean {
    return state === "pending" || state === "processing" || state === "ready";
  }

  #reserve(lead: FakeLead, body: Json): ApiAnswer | string {
    const request = JSON.stringify(body);
    const known = this.uploads.find((upload) => upload.lead === lead && upload.clientId === body.client_upload_id);
    if (known) return known.request === request ? this.#grant(known) : "MESSAGE_ID_CONFLICT";
    if (!lead.business.takesUploads) return "UPLOADS_DISABLED";
    this.#attempts = this.#attempts.filter((at) => at > this.#now() - 60_000);
    if (this.#attempts.length >= this.attemptsPerMinute) {
      return this.#limited(Math.ceil((this.#attempts[0]! + 60_000 - this.#now()) / 1000) || 1);
    }
    this.#attempts.push(this.#now());
    const mine = this.reserved.filter((upload) => upload.lead === lead);
    if (mine.filter(({ state }) => state === "pending").length >= 2) {
      this.overbooked++;
      return this.#limited(30);
    }
    const {
      filename: name,
      content_type: type,
      size,
    } = body as { filename: string; content_type: string; size: number };
    if (this.reserved.reduce((sum, upload) => sum + upload.size, size) > this.capacity) return "UPLOAD_UNAVAILABLE";
    const number = String(++this.#ids).padStart(4, "0");
    const upload: FakeUpload = {
      id: `upload_${number}`,
      clientId: body.client_upload_id as string,
      request,
      lead,
      name,
      type,
      size,
      url: `https://storage.example.com/temporary-${number}?signature=${number}`,
      headers: { "Content-Type": type, "x-goog-content-length-range": `0,${size}` },
      state: "pending",
      grantedAt: this.#now(),
      isStored: false,
      completedAt: 0,
      mediaId: `media_v${number}`,
      isAttached: false,
    };
    this.uploads.push(upload);
    return this.#grant(upload);
  }

  #limited(seconds: number): ApiAnswer {
    const message = "Please wait before sending another file.";
    const payload = { code: "UPLOAD_RATE_LIMITED", retry_after: seconds };
    return { status: 429, body: { status: 429, success: false, message, payload } };
  }

  /** The same each time, whatever became of the upload: a repeated request gets the first answer. */
  #grant({ id, url, headers }: FakeUpload): ApiAnswer {
    const payload = { upload_id: id, upload_url: url, method: "PUT", required_headers: headers, expires_in: 600 };
    return { status: 201, body: { status: 201, success: true, message: "success", payload } };
  }

  #answer(status: number, { id, state, reason, mediaId }: FakeUpload): ApiAnswer {
    const payload = {
      upload_id: id,
      state,
      ...(state === "ready" ? { media_id: mediaId } : {}),
      ...(reason ? { reason } : {}),
    };
    return { status, body: { status, success: true, message: "success", payload } };
  }

  #update(upload: FakeUpload): void {
    if (upload.state === "pending" && this.#now() > upload.grantedAt + GRANT_MS) upload.state = "expired";
    const isKept = this.#now() <= upload.completedAt + this.scanMs + KEPT_MS;
    if (upload.state === "ready" && !upload.isAttached && !isKept) upload.state = "expired";
    if (upload.state !== "processing" || !this.scannerWorks) return;
    if (this.#now() < upload.completedAt + this.scanMs) return;
    const reason = this.verdicts.get(upload.name);
    upload.state = !reason ? "ready" : reason === "PROCESSING_FAILED" ? "failed" : "rejected";
    if (reason) upload.reason = reason;
    else if (!isKept) upload.state = "expired";
  }
}
