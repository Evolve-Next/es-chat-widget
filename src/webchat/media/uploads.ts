import type { FilesApi, Grant } from "../contract/files-api";
import type { FileKind } from "../contract/limits";
import { LIMITS } from "../contract/limits";
import type { Failure, Submission } from "../contract/visitor";
import type { Answer } from "../contract/visitor-api";
import { MAX_RETRIES } from "../conversation/backoff";
import type { Capabilities } from "../conversation/message";
import { Scope } from "../conversation/scope";
import type { Attachment, Checked, CheckedFile, Refusal } from "./formats";
import { checkFiles } from "./formats";
import { Observable } from "./observable";
import type { Chat, MediaPorts } from "./ports";
import type { Requests } from "./requests";
import { Reservation } from "./reservation";
import type { Session } from "./session";

/** One file on its way. When it is done it leaves the list, and the engine shows its message instead. */
export interface Upload {
  key: string;
  name: string;
  kind: FileKind;
  /** Bytes. */
  size: number;
  caption: string;
  isVoice: boolean;
  /** `checking`: the API looks at the file. */
  state: "waiting" | "uploading" | "checking" | "failed";
  /** Of the transfer, from 0 to 1. */
  progress: number;
  /** A code of the contract, `NETWORK`, `UPLOAD_EXPIRED` or `STORAGE_REFUSED`. `uploadProblem` has the text. */
  failure: string | null;
  /** Whether `retry(key)` can help. */
  canRetry: boolean;
  /** Milliseconds since 1970: a retry before that would be refused. */
  retryAt: number | null;
}

export interface UploadsState {
  /** So many files went down with their conversation. Say so with `MEDIA_TEXT.unsent`, then `dismissUnsent`. */
  unsent: number;
  /** In the order in which the Visitor sent them. */
  items: Upload[];
  /** The Visitor can send files now. Never before the first accepted text. */
  isAllowed: boolean;
  /** Milliseconds since 1970: the API wants no new file until then. They go on by themselves. */
  pausedUntil: number | null;
}

export interface Uploads {
  getState(): UploadsState;
  subscribe(listener: (state: UploadsState) => void): () => void;
  /** Sends one selection, each file as a message of its own. What cannot go is in `refused`, and the rest goes. */
  add(selection: Attachment[]): { keys: string[]; refused: Checked<Refusal | "UPLOADS_DISABLED">["refused"] };
  retry(key: string): void;
  /** Stops a file, or takes a failed one off the list. */
  cancel(key: string): void;
  /** The Visitor has read that files were not sent. */
  dismissUnsent(): void;
}

/** How often a transfer without a readable answer is repeated. */
const MAX_REPEATS = 2;
/** A transfer that sends nothing for this long is started again. */
const STALL_MS = 60_000;
/** How often an upload starts from the beginning because its grant was no longer good. */
const MAX_RENEWALS = 2;
/** The next file waits no longer than this for the news that a cancelled one is gone. */
const CLEARING_MS = 10_000;

/** The same file would fail again. */
const FINAL = new Set([
  "FILE_TOO_LARGE",
  "UNSUPPORTED_FILE_TYPE",
  "FILE_MISMATCH",
  "FILE_MALFORMED",
  "FILE_ENCRYPTED",
  "FILE_UNSAFE",
  "VALIDATION_FAILED",
  "INVALID_REQUEST",
]);
interface Item {
  view: Upload;
  file: CheckedFile;
  /** From the start to the end of one attempt. */
  work: Scope | null;
  reservation: Reservation | null;
  /** Gives the place in the line of transfers to the next file. */
  leave: () => void;
  /** Settles when nothing of an earlier attempt is reserved any more. */
  cleared: Promise<unknown>;
  renewals: number;
  mediaId: string | null;
  isHandedOver: boolean;
}

/** What a stalled transfer resolves to, beside the HTTP status. */
const STALLED = -1;

type FailedOutcome = { code: string; resumes?: boolean; retryAt?: number; renew?: boolean };
type Outcome = { mediaId: string } | FailedOutcome;

const isDone = (outcome: object): outcome is { mediaId: string } => "mediaId" in outcome;

/** The files of one conversation. Gone with it, and so is everything that they were waiting for. */
export class UploadQueue {
  items: Item[] = [];
  pausedUntil = 0;
  /** Local pictures awaiting their message on this page. */
  pictures = new Map<string, Blob>();

  private _session: Session;
  private _api: FilesApi;
  private _ports: MediaPorts;
  private _chat: Chat;
  private _requests: Requests;
  private _changed: () => void;
  private _transfers = 0;
  private _off: () => void;
  /** All that the API may still hold for a file without a message. */
  private _reservations = new Set<Reservation>();
  /** Messages with a file that the engine has not got accepted yet. */
  private _sending = new Map<string, Item>();
  /** Those of them that the API refused because Visitors can send no files any more. */
  private _turnedOff = new Set<string>();

  constructor(options: {
    session: Session;
    api: FilesApi;
    ports: MediaPorts;
    chat: Chat;
    requests: Requests;
    changed: () => void;
    /** The API says that Visitors can send no files. */
    off: () => void;
  }) {
    this._session = options.session;
    this._api = options.api;
    this._ports = options.ports;
    this._chat = options.chat;
    this._requests = options.requests;
    this._changed = options.changed;
    this._off = options.off;
    options.session.scope.onClose(() => {
      for (const { work } of this.items) work?.close();
    });
  }

  add(files: CheckedFile[], isVoice: boolean): string[] {
    const items = files.map((file): Item => ({
      view: {
        key: this._newId(),
        name: file.name,
        kind: file.kind,
        size: file.file.size,
        caption: file.caption,
        isVoice,
        state: "waiting",
        progress: 0,
        failure: null,
        canRetry: false,
        retryAt: null,
      },
      file,
      work: null,
      reservation: null,
      leave: () => {},
      cleared: Promise.resolve(),
      renewals: 0,
      mediaId: null,
      isHandedOver: false,
    }));
    this.items.push(...items);
    this._changed();
    this._next();
    return items.map(({ view }) => view.key);
  }

  retry(key: string): void {
    const item = this._find(key);
    if (!item?.view.canRetry) return;
    item.renewals = 0;
    this._wait(item);
    this._next();
  }

  cancel(key: string): void {
    const item = this._find(key);
    if (!item) return;
    this.items = this.items.filter((other) => other !== item);
    this._stop(item);
    this._changed();
  }

  /** Files that would be lost if the conversation ended now. */
  get unsent(): number {
    return this.items.filter(({ isHandedOver }) => !isHandedOver).length + this._sending.size;
  }

  /** The page goes away, or the chat does: gives every place back at once. */
  leave(): void {
    const { scope } = this._session;
    for (const reservation of this._reservations) {
      void reservation
        .abandon((request) => this._repeat(scope, request, Infinity))
        .then(() => this._reservations.delete(reservation));
    }
    for (const item of this.items) {
      if (item.view.state === "failed") item.reservation = null;
      // Should the page come back, the Visitor can send it again
      else this._fail(item, { code: "UPLOAD_EXPIRED" });
    }
  }

  /** Visitors can send no files any more, the ones that are under way included. */
  disable(): void {
    for (const item of this.items) if (item.view.state !== "failed") this._fail(item, { code: "UPLOADS_DISABLED" });
  }

  /** The chat takes nothing now. The API would refuse the files that it has not got yet, one after the other. */
  private _halt(code: string): void {
    for (const item of this.items) {
      if (item.view.state === "waiting" || item.view.state === "uploading") this._fail(item, { code });
    }
  }

  /** Something changed in the chat: a file that is ready may be able to go now. */
  handOver(): void {
    const { items } = this._chat.getState();
    for (const [key, sent] of this._sending) {
      const item = items.find((item) => item.key === key && item.id === null);
      if (!item) {
        this._sending.delete(key);
        if (!items.some((message) => message.key === key)) this.pictures.delete(key);
      }
      if (item?.failure === "FILE_NOT_FOUND") {
        this._takeBack(key, sent);
        continue;
      }
      if (item?.failure !== "UPLOADS_DISABLED") this._turnedOff.delete(key);
      else if (!this._turnedOff.has(key)) {
        this._turnedOff.add(key);
        this._off();
        this.disable();
      }
    }
    for (const item of [...this.items]) {
      const { mediaId, file, view } = item;
      // The engine takes nothing while it asks the Visitor about unsent texts
      if (!mediaId || item.isHandedOver || this._chat.getState().ended || !this._session.scope.holds()) continue;
      // Sending changes the chat, which brings us here again
      item.isHandedOver = true;
      const key = this._chat.send(submissionOf(file, mediaId, view.isVoice));
      if (key === null) {
        item.isHandedOver = false;
        continue;
      }
      this._sending.set(key, item);
      if (file.kind === "image") this.pictures.set(key, file.file);
      if (item.reservation) this._reservations.delete(item.reservation);
      this.items = this.items.filter((other) => other !== item);
      item.work?.close();
      this._changed();
    }
  }

  private _find(key: string): Item | undefined {
    return this.items.find((item) => item.view.key === key && !item.isHandedOver);
  }

  private _newId(): string {
    return `upl_${Array.from(this._ports.randomBytes(16), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  }

  private _show(item: Item, change: Partial<Upload>): void {
    item.view = { ...item.view, ...change };
    this._changed();
  }

  private _wait(item: Item): void {
    this._show(item, { state: "waiting", progress: 0, failure: null, canRetry: false, retryAt: null });
  }

  /** Starts as many files as may go at once. */
  private _next(): void {
    while (this._transfers < LIMITS.simultaneousUploads && !this.pausedUntil && this._session.scope.active) {
      const item = this.items.find(({ view, work }) => view.state === "waiting" && !work);
      if (!item) return;
      this._transfers++;
      let isIn = true;
      item.leave = () => {
        if (!isIn) return;
        isIn = false;
        this._transfers--;
        this._next();
      };
      item.work = new Scope(this._ports.clock, () => this._session.scope.holds());
      void this._run(item, item.work);
    }
  }

  private async _run(item: Item, work: Scope): Promise<void> {
    await work.settle(item.cleared);
    const outcome = await work.settle(this._attempt(item, work));
    if (isDone(outcome)) {
      item.leave();
      item.mediaId = outcome.mediaId;
      return this.handOver();
    }
    if (!outcome.renew || !this._renew(item)) this._fail(item, outcome);
  }

  /** Starts from the beginning, with a new reservation. @returns false when that was done often enough */
  private _renew(item: Item): boolean {
    if (item.renewals >= MAX_RENEWALS) return false;
    item.renewals++;
    this._stop(item);
    this._wait(item);
    this._next();
    return true;
  }

  /**
   * The API keeps a file for a day until a message takes it. This message came later, such as after a night without a
   * connection. The file is still here, so it goes again instead of the message.
   */
  private _takeBack(key: string, item: Item): void {
    this._sending.delete(key);
    item.isHandedOver = false;
    item.mediaId = null;
    this.items.push(item);
    this._chat.discard(key);
    if (!this._renew(item)) this._fail(item, { code: "UPLOAD_EXPIRED" });
  }

  private async _attempt(item: Item, work: Scope): Promise<Outcome> {
    const { name, type, file } = item.file;
    item.reservation ??= new Reservation(
      this._api,
      this._session.secret,
      { clientUploadId: this._newId(), name, type, size: file.size },
      this._ports.clock.now,
    );
    const { reservation } = item;
    this._reservations.add(reservation);
    const grant = await this._repeat(work, () => reservation.ask());
    if (!grant.ok) return this._refused(grant);
    if (!reservation.isStored) {
      const problem = await this._store(item, work, reservation, grant.value);
      if (problem) return problem;
      reservation.isStored = true;
    }
    return this._check(item, work, grant.value.uploadId);
  }

  private _refused(failure: Failure): Outcome {
    if (failure.code === "UPLOADS_DISABLED") {
      this._off();
      this.disable();
    }
    if (failure.verdict === "unavailable") this._halt(failure.code);
    const resumes = failure.verdict === "transient";
    if (!failure.retryAfterMs) return { code: failure.code, resumes };
    return { code: failure.code, resumes, retryAt: this._ports.clock.now() + failure.retryAfterMs };
  }

  /** Writes the file into the storage. @returns null when it is there */
  private async _store(
    item: Item,
    work: Scope,
    reservation: Reservation,
    { url, headers, uploadId }: Grant,
  ): Promise<Outcome | null> {
    const { secret } = this._session;
    let stalls = 0;
    // A line that carries nothing for ten minutes will not carry it with a new grant either
    const expired = (): Outcome =>
      stalls ? { code: "NETWORK", resumes: true } : { code: "UPLOAD_EXPIRED", renew: true };
    for (let failures = 0; ;) {
      await this._requests.online(work);
      if (this._ports.clock.now() >= reservation.expiresAt) return expired();
      this._show(item, { state: "uploading", progress: 0 });
      const status = await work.settle(this._put(item, work, url, headers));
      // 412: an earlier attempt arrived, although its answer did not. The API checks what is there
      if ((status >= 200 && status < 300) || status === 412) return null;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
        return { code: "STORAGE_REFUSED", renew: true };
      }
      if (status === STALLED) stalls++;
      else failures++;
      await work.sleep(this._requests.waitAfter(Math.max(failures, 1)));
      // Even a refusal can be unreadable here. The API knows what became of the upload
      const answer = await this._repeat(work, () => this._api.progress(secret, uploadId));
      if (!answer.ok) return this._lost(answer);
      const { state } = answer.value;
      if (state === "expired") return expired();
      if (state !== "pending") return null;
      if (failures > MAX_REPEATS) return { code: "NETWORK", resumes: true };
    }
  }

  /** A refusal about one upload. */
  private _lost(failure: Failure): Outcome {
    // The API has no such upload any more
    return failure.code === "FILE_NOT_FOUND" ? { code: "UPLOAD_EXPIRED", renew: true } : this._refused(failure);
  }

  private async _put(item: Item, work: Scope, url: string, headers: Record<string, string>): Promise<number> {
    const abort = new AbortController();
    const forget = work.onClose(() => abort.abort());
    let hasStalled = false;
    const giveUp = () => {
      hasStalled = true;
      abort.abort();
    };
    let stopWatch = work.after(STALL_MS, giveUp);
    const { file } = item.file;
    try {
      const status = await this._ports.put({
        url,
        headers,
        body: file,
        signal: abort.signal,
        onProgress: (sentBytes) => {
          if (!work.active || abort.signal.aborted) return;
          stopWatch();
          stopWatch = work.after(STALL_MS, giveUp);
          this._show(item, { progress: Math.min(sentBytes / file.size, 1) });
        },
      });
      return hasStalled ? STALLED : status;
    } finally {
      stopWatch();
      forget();
    }
  }

  /** Has the API check the file, and waits for the result however long it takes. */
  private async _check(item: Item, work: Scope, uploadId: string): Promise<Outcome> {
    const { secret } = this._session;
    for (let waits = 1, isNews = true; ; waits++) {
      // When nobody answered, look first whether the API has heard it
      const answer = await this._repeat(work, () => {
        const tell = isNews;
        isNews = false;
        return tell ? this._api.complete(secret, uploadId) : this._api.progress(secret, uploadId);
      });
      if (!answer.ok) return this._lost(answer);
      const { state, mediaId, reason } = answer.value;
      if (mediaId) return { mediaId };
      if (state === "rejected" || state === "failed") return { code: reason ?? "PROCESSING_FAILED" };
      if (state === "expired") return { code: "UPLOAD_EXPIRED", renew: true };
      if (state === "cancelled") return { code: "UPLOAD_EXPIRED" };
      if (state === "pending") {
        // It did not hear that the file is there, or the file is not
        if (waits > MAX_RETRIES) return { code: "STORAGE_REFUSED", renew: true };
        isNews = true;
      } else {
        if (item.reservation) item.reservation.isTaken = true;
        this._show(item, { state: "checking", progress: 1 });
        item.leave();
      }
      await work.sleep(this._requests.waitAfter(waits));
    }
  }

  private _fail(item: Item, { code, resumes = false, retryAt }: FailedOutcome): void {
    if (item.view.state === "failed") return;
    // Before its place goes to the next file, or it would be the next one itself
    item.view = {
      ...item.view,
      state: "failed",
      failure: code,
      canRetry: !FINAL.has(code),
      retryAt: retryAt ?? null,
    };
    if (resumes && item.reservation?.isTaken) {
      // A retry only has to ask how the check went. Any other reservation would keep a place from the other files
      item.work?.close();
      item.work = null;
      item.leave();
    } else {
      this._stop(item);
    }
    this._changed();
  }

  /** Ends the attempt and gives back what the API reserved for it. The place in the line is free after that. */
  private _stop(item: Item): void {
    const { reservation, leave } = item;
    item.work?.close();
    item.work = null;
    item.reservation = null;
    item.mediaId = null;
    if (!reservation) return leave();
    const { scope } = this._session;
    const released = reservation
      .release((request) => this._repeat(scope, request, Infinity))
      .then(() => this._reservations.delete(reservation));
    item.cleared = Promise.race([released, scope.sleep(CLEARING_MS)]);
    void scope.settle(item.cleared).then(leave);
  }

  private _repeat<T>(scope: Scope, request: () => Promise<Answer<T>>, times?: number): Promise<Answer<T>> {
    return this._requests.repeat(scope, request, {
      times,
      onWait: ({ code }, ms) => {
        if (code === "UPLOAD_RATE_LIMITED") this._pause(ms);
      },
    });
  }

  private _pause(ms: number): void {
    const until = this._ports.clock.now() + ms;
    if (until <= this.pausedUntil) return;
    this.pausedUntil = until;
    this._changed();
    this._session.scope.after(ms, () => {
      if (this.pausedUntil !== until) return;
      this.pausedUntil = 0;
      this._changed();
      this._next();
    });
  }
}

const submissionOf = ({ kind, name, caption }: CheckedFile, id: string, voice: boolean): Submission => {
  const words = caption ? { caption } : {};
  switch (kind) {
    case "image":
      return { type: "image", image: { id, ...words } };
    case "video":
      return { type: "video", video: { id, ...words } };
    case "audio":
      return { type: "audio", audio: { id, voice } };
    case "document":
      return { type: "document", document: { id, filename: name, ...words } };
  }
};

/** What the screen gets: the queue of the current conversation, or none. */
export const createUploads = (options: {
  isEnabled: boolean;
  /** The queue of this moment. */
  queue: () => UploadQueue | null;
  chat: Chat;
}): Uploads & {
  publish(): void;
  refresh(): UploadQueue | null;
  addVoice(file: File): string | null;
  switchOff(): void;
  /** A conversation ended with so many files that were not sent. */
  lose(count: number): void;
} => {
  const { chat } = options;
  const state = new Observable<UploadsState>({ items: [], isAllowed: false, pausedUntil: null, unsent: 0 });
  let unsent = 0;
  /** What the engine believed when the API said that uploads are off. Its next word on it counts again. */
  let outdated: Capabilities | null = null;

  const publish = () => {
    const queue = options.queue();
    const { capabilities } = chat.getState();
    const before = state.getState();
    const next: UploadsState = {
      items: (queue?.items ?? []).map(({ view }) => view),
      isAllowed: options.isEnabled && queue !== null && capabilities.canUpload && capabilities !== outdated,
      pausedUntil: queue?.pausedUntil || null,
      unsent,
    };
    const isSame =
      before.isAllowed === next.isAllowed &&
      before.pausedUntil === next.pausedUntil &&
      before.unsent === unsent &&
      before.items.length === next.items.length &&
      before.items.every((item, index) => item === next.items[index]);
    if (!isSame) state.set(next);
  };

  /** Follows the chat: another conversation, or uploads that were switched off or on. @returns the queue, if open */
  const refresh = () => {
    publish();
    const queue = options.queue();
    if (!state.getState().isAllowed) queue?.disable();
    queue?.handOver();
    return state.getState().isAllowed ? queue : null;
  };

  return {
    getState: state.getState,
    subscribe: state.subscribe,
    add(selection) {
      const queue = refresh();
      if (!queue) {
        return { keys: [], refused: selection.map(({ file }) => ({ name: file.name, reason: "UPLOADS_DISABLED" })) };
      }
      const { accepted, refused } = checkFiles(selection);
      return { keys: queue.add(accepted, false), refused };
    },
    addVoice: (file) => refresh()?.add(checkFiles([{ file }]).accepted, true)[0] ?? null,
    retry: (key) => refresh()?.retry(key),
    cancel(key) {
      refresh();
      options.queue()?.cancel(key);
    },
    dismissUnsent() {
      unsent = 0;
      publish();
    },
    publish,
    refresh,
    switchOff() {
      outdated = chat.getState().capabilities;
      chat.checkAvailability();
    },
    lose(count) {
      unsent += count;
    },
  };
};
