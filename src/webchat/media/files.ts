import type { FilesApi } from "../contract/files-api";
import type { FileKind } from "../contract/limits";
import { FORMATS } from "../contract/limits";
import { Scope } from "../conversation/scope";
import { plainType } from "./formats";
import type { MediaPorts } from "./ports";
import type { Requests } from "./requests";
import type { Session } from "./session";

export type FileView =
  | { state: "loading" }
  | {
      state: "ready";
      /** `blob:` address. Good until the viewer is closed or the conversation ends. */
      url: string;
      /** How to show it in the chat; null: only to save, with `download` and `safeFileName`, never to open. */
      inline: Exclude<FileKind, "document"> | null;
      size: number;
    }
  /** Removed, expired, or not of this conversation: "This attachment is no longer available". */
  | { state: "unavailable" }
  /** `retry(id)` can help. */
  | { state: "failed" };

export interface Files {
  /** A picture just sent from this tab, for its first display only. */
  takePicture(key: string): Blob | undefined;
  /**
   * Shows one file, or its preview by `previewId`. `listener` hears the state now and each time it changes.
   *
   * @returns closes the viewer. The file stays in memory as long as anybody views it
   */
  view(file: { id: string; available: boolean; download?: boolean }, listener: (view: FileView) => void): () => void;
  /** Loads a file again that `failed`. */
  retry(id: string): void;
}

interface Entry {
  key: string | symbol;
  id: string;
  view: FileView;
  viewers: Set<(view: FileView) => void>;
  work: Scope;
}

/** What a page can show without running anything in it. All other types become bytes without a meaning. */
const inlineKind = (type: string) => {
  const kind = FORMATS.find((format) => format.type === type)?.kind;
  return kind && kind !== "document" ? kind : null;
};

/** The files of one conversation that are on the screen, each of them loaded once. */
export class FileCache {
  private _entries = new Map<string | symbol, Entry>();
  private _session: Session;
  private _api: FilesApi;
  private _ports: MediaPorts;
  private _requests: Requests;

  constructor(options: { session: Session; api: FilesApi; ports: MediaPorts; requests: Requests }) {
    this._session = options.session;
    this._api = options.api;
    this._ports = options.ports;
    this._requests = options.requests;
    options.session.scope.onClose(() => {
      for (const entry of [...this._entries.values()]) this._drop(entry);
    });
  }

  view(id: string, listener: (view: FileView) => void, download = false): () => void {
    // A save needs its own fresh permission, even while the original is on screen.
    const key = download ? Symbol() : id;
    let entry = this._entries.get(key);
    if (!entry) {
      entry = { key, id, view: { state: "loading" }, viewers: new Set(), work: this._newWork() };
      this._entries.set(key, entry);
      void this._load(entry);
    }
    const { viewers } = entry;
    // A function of its own for each viewer, so that the same listener can look twice
    const viewer = (view: FileView) => listener(view);
    viewers.add(viewer);
    tell(viewer, entry.view);
    const watched = entry;
    return () => {
      if (viewers.delete(viewer) && !viewers.size) this._drop(watched);
    };
  }

  retry(id: string): void {
    const entry = this._entries.get(id);
    if (entry?.view.state !== "failed") return;
    this._show(entry, { state: "loading" });
    void this._load(entry);
  }

  private _newWork(): Scope {
    return new Scope(this._ports.clock, () => this._session.scope.holds());
  }

  private async _load(entry: Entry): Promise<void> {
    const { id, work } = entry;
    const abort = new AbortController();
    const forget = work.onClose(() => abort.abort());
    const answer = await this._requests.repeat(work, () => this._api.file(this._session.secret, id, abort.signal));
    forget();
    if (!answer.ok) {
      return this._show(entry, { state: answer.code === "FILE_NOT_FOUND" ? "unavailable" : "failed" });
    }
    const type = plainType(answer.value.type);
    const inline = inlineKind(type);
    // A `blob:` address belongs to the customer's website. As a page or a drawing, the file could act in its name
    const content = answer.value.slice(0, answer.value.size, inline ? type : "application/octet-stream");
    this._show(entry, { state: "ready", url: this._ports.urls.create(content), inline, size: content.size });
  }

  private _show(entry: Entry, view: FileView): void {
    entry.view = view;
    for (const viewer of [...entry.viewers]) tell(viewer, view);
  }

  private _drop(entry: Entry): void {
    if (this._entries.get(entry.key) !== entry) return;
    this._entries.delete(entry.key);
    entry.viewers.clear();
    entry.work.close();
    if (entry.view.state === "ready") this._ports.urls.revoke(entry.view.url);
  }
}

const tell = (viewer: (view: FileView) => void, view: FileView) => {
  try {
    viewer(view);
  } catch (error) {
    console.error("[Web chat]", error);
  }
};

/** What the screen gets: the files of the current conversation. */
export const createFiles = (current: () => FileCache | null, takePicture: Files["takePicture"]): Files => ({
  takePicture,
  view({ id, available, download }, listener) {
    const cache = available ? current() : null;
    if (cache) return cache.view(id, listener, download);
    tell(listener, { state: "unavailable" });
    return () => {};
  },
  retry: (id) => current()?.retry(id),
});
