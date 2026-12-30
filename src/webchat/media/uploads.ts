import type { FilesApi, UploadProgress } from "../contract/files-api";
import type { FileKind } from "../contract/limits";
import { LIMITS } from "../contract/limits";
import type { Failure, Submission } from "../contract/visitor";
import type { Answer } from "../contract/visitor-api";
import { backoff, MAX_RETRIES } from "../conversation/backoff";
import type { Scope } from "../conversation/scope";
import type { Attachment, Checked, CheckedFile, Refusal } from "./formats";
import { checkFiles } from "./formats";
import { Observable } from "./observable";
import type { Chat, MediaPorts } from "./ports";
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
}

/** A limit that lasts longer than this is a failure, with the time when to try again. */
const LONGEST_PAUSE_MS = 2 * 60_000;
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
/** The engine has to know: the conversation is over, or Web chat is. */
const OVER = new Set(["expired", "revoked", "credential", "hidden", "update"]);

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

type FailedOutcome = { code: string; resumes?: boolean; retryAt?: number; renew?: boolean };
type Outcome = { mediaId: string } | FailedOutcome;

const isDone = (outcome: object): outcome is { mediaId: string } => "mediaId" in outcome;

/** The files of one conversation. Gone with it, and so is everything that they were waiting for. */
export class UploadQueue {
  items: Item[] = [];
  pausedUntil = 0;

  private _session: Session;
  private _api: FilesApi;
  private _ports: MediaPorts;
  private _chat: Chat;
  private _changed: () => void;
  private _newScope: (session: Session) => Scope;
  private _transfers = 0;

  constructor(options: {
    session: Session;
    api: FilesApi;
    ports: MediaPorts;
    chat: Chat;
    changed: () => void;
    newScope: (session: Session) => Scope;
  }) {
    this._session = options.session;
    this._api = options.api;
    this._ports = options.ports;
    this._chat = options.chat;
    this._changed = options.changed;
    this._newScope = options.newScope;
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

  /** Visitors can send no files any more, the ones that are under way included. */
  disable(): void {
    for (const item of this.items) if (item.view.state !== "failed") this._fail(item, { code: "UPLOADS_DISABLED" });
  }

  /** Something changed in the chat: a file that is ready may be able to go now. */
  handOver(): void {
    for (const item of [...this.items]) {
      const { mediaId, file, view } = item;
      // The engine takes nothing while it asks the Visitor about unsent texts
      if (!mediaId || item.isHandedOver || this._chat.getState().ended || !this._session.scope.holds()) continue;
      // Sending changes the chat, which brings us here again
      item.isHandedOver = true;
      if (this._chat.send(submissionOf(file, mediaId, view.isVoice)) === null) {
        item.isHandedOver = false;
        continue;
      }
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
      item.work = this._newScope(this._session);
      void this._run(item, item.work);
    }
  }

  private async _run(item: Item, work: Scope): Promise<void> {
    await work.settle(item.cleared);
    const outcome = await this._attempt(item, work);
    if (isDone(outcome)) {
      item.mediaId = outcome.mediaId;
      return this.handOver();
    }
    if (outcome.renew && item.renewals < MAX_RENEWALS) {
      item.renewals++;
      this._stop(item);
      this._wait(item);
      return this._next();
    }
    this._fail(item, outcome);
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
    const grant = await this._repeat(work, () => reservation.ask());
    if (!grant.ok) return this._refused(grant);
    if (!reservation.isStored) {
      const problem = await this._store(item, work, reservation);
      if (problem) return problem;
      reservation.isStored = true;
    }
    return this._check(item, work, grant.value.uploadId);
  }

  private _refused(failure: Failure): Outcome {
    if (OVER.has(failure.verdict)) this._chat.checkAvailability();
    if (failure.code === "UPLOADS_DISABLED") {
      this._chat.checkAvailability();
      this.disable();
    }
    const resumes = failure.verdict === "transient";
    if (!failure.retryAfterMs) return { code: failure.code, resumes };
    return { code: failure.code, resumes, retryAt: this._ports.clock.now() + failure.retryAfterMs };
  }

  /** Writes the file into the storage. @returns null when it is there */
  private async _store(item: Item, work: Scope, reservation: Reservation): Promise<Outcome | null> {
    const { url, headers } = reservation.grant!;
    for (let failures = 0; ;) {
      await this._online(work);
      if (this._ports.clock.now() >= reservation.expiresAt) return { code: "UPLOAD_EXPIRED", renew: true };
      this._show(item, { state: "uploading", progress: 0 });
      const status = await work.settle(this._put(item, work, url, headers));
      // 412: an earlier attempt arrived, although its answer did not. The API checks what is there
      if ((status >= 200 && status < 300) || status === 412) return null;
      if (status && status < 500 && status !== 408 && status !== 429) return { code: "STORAGE_REFUSED", renew: true };
      if (++failures > MAX_RETRIES) return { code: "NETWORK", resumes: true };
      await work.sleep(backoff(failures, this._ports.random));
    }
  }

  private async _put(item: Item, work: Scope, url: string, headers: Record<string, string>): Promise<number> {
    const abort = new AbortController();
    const giveUp = () => abort.abort();
    const forget = work.onClose(giveUp);
    let stopWatch = work.after(STALL_MS, giveUp);
    const { file } = item.file;
    try {
      return await this._ports.put({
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
    } finally {
      stopWatch();
      forget();
    }
  }

  /** Has the API check the file, and waits for the result however long it takes. */
  private async _check(item: Item, work: Scope, uploadId: string): Promise<Outcome> {
    const { secret } = this._session;
    let answer: Answer<UploadProgress> = await work.settle(this._api.complete(secret, uploadId));
    for (let failures = 0, waits = 0; ;) {
      if (!answer.ok) {
        // The API has no such upload any more
        if (answer.code === "FILE_NOT_FOUND") return { code: "UPLOAD_EXPIRED", renew: true };
        if (answer.verdict !== "transient" || ++failures > MAX_RETRIES) return this._refused(answer);
        await work.sleep(Math.max(backoff(failures, this._ports.random), answer.retryAfterMs));
      } else {
        failures = 0;
        const { state, mediaId, reason } = answer.value;
        if (mediaId) return { mediaId };
        if (state === "rejected" || state === "failed") return { code: reason ?? "PROCESSING_FAILED" };
        if (state === "expired") return { code: "UPLOAD_EXPIRED", renew: true };
        if (state === "cancelled") return { code: "UPLOAD_EXPIRED" };
        waits++;
        if (state === "pending") {
          // It has not heard that the file is there, or the file is not
          if (waits > MAX_RETRIES) return { code: "STORAGE_REFUSED", renew: true };
        } else {
          this._show(item, { state: "checking", progress: 1 });
          item.leave();
        }
        await work.sleep(backoff(waits, this._ports.random));
        if (state === "pending") {
          answer = await work.settle(this._api.complete(secret, uploadId));
          continue;
        }
      }
      await this._online(work);
      answer = await work.settle(this._api.progress(secret, uploadId));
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
    if (resumes) {
      // The same reservation serves the next attempt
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
    const released = reservation.release((request) => this._repeat(scope, request, Infinity));
    item.cleared = Promise.race([released, scope.sleep(CLEARING_MS)]);
    void scope.settle(item.cleared).then(leave);
  }

  /** Repeats a request that nobody answered, or that came too early. */
  private async _repeat<T>(scope: Scope, request: () => Promise<Answer<T>>, times = MAX_RETRIES): Promise<Answer<T>> {
    for (let failures = 0; ;) {
      await this._online(scope);
      const answer = await scope.settle(request());
      if (answer.ok || answer.verdict !== "transient" || answer.retryAfterMs > LONGEST_PAUSE_MS) return answer;
      if (++failures > times) return answer;
      const wait = Math.max(backoff(failures, this._ports.random), answer.retryAfterMs);
      if (answer.code === "UPLOAD_RATE_LIMITED") this._pause(wait);
      await scope.sleep(wait);
    }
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

  private async _online(scope: Scope): Promise<void> {
    if (this._chat.getState().isOnline) return;
    await new Promise<void>((resolve) => {
      const stop = this._chat.subscribe(({ isOnline }) => {
        if (!isOnline) return;
        stop();
        if (scope.holds()) resolve();
      });
      scope.onClose(stop);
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
  session: () => Session | null;
  newQueue: (session: Session, changed: () => void) => UploadQueue;
  chat: Chat;
}): Uploads & { refresh(): void; addVoice(file: File): Checked["refused"] } => {
  const { chat } = options;
  const state = new Observable<UploadsState>({ items: [], isAllowed: false, pausedUntil: null });
  let queue: UploadQueue | null = null;
  let session: Session | null = null;

  const publish = () => {
    const before = state.getState();
    const isAllowed = options.isEnabled && session !== null && chat.getState().capabilities.canUpload;
    const next: UploadsState = {
      items: (queue?.items ?? []).map(({ view }) => view),
      isAllowed,
      pausedUntil: queue?.pausedUntil || null,
    };
    const isSame =
      before.isAllowed === isAllowed &&
      before.pausedUntil === next.pausedUntil &&
      before.items.length === next.items.length &&
      before.items.every((item, index) => item === next.items[index]);
    if (!isSame) state.set(next);
  };

  /** Follows the chat: another conversation, or uploads that were switched off or on. */
  const refresh = () => {
    const current = options.session();
    if (current !== session) {
      session = current;
      queue = current && options.newQueue(current, publish);
    }
    publish();
    if (!state.getState().isAllowed) queue?.disable();
    queue?.handOver();
  };

  const add = (selection: Attachment[], isVoice: boolean) => {
    refresh();
    const checked = checkFiles(selection);
    if (state.getState().isAllowed && queue) {
      return { keys: queue.add(checked.accepted, isVoice), refused: checked.refused };
    }
    return {
      keys: [],
      refused: selection.map(({ file }) => ({ name: file.name, reason: "UPLOADS_DISABLED" as const })),
    };
  };

  return {
    getState: state.getState,
    subscribe: state.subscribe,
    add: (selection) => add(selection, false),
    addVoice: (file) => add([{ file }], true).refused as Checked["refused"],
    retry(key) {
      refresh();
      if (state.getState().isAllowed) queue?.retry(key);
    },
    cancel(key) {
      refresh();
      queue?.cancel(key);
    },
    refresh,
  };
};
