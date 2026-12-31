/** Files, a microphone and a place without an API or a browser behind them: for Storybook and for tests of the screen. */
import type { Features } from "../contract/features";
import type { FileView, Media, Upload, UploadsState, VoiceState } from "../media";

export interface SampleMedia extends Media {
  setUploads(change: Partial<UploadsState>): void;
  setVoice(state: VoiceState): void;
  /** Shows the file again, now that `files` has something else for it. */
  setFile(id: string, view: FileView): void;
  /** What the Visitor did. */
  calls: string[];
}

export const ALL_FEATURES: Features = { uploads: true, voice: true, location: true };

let count = 0;
export const sampleUpload = (more: Partial<Upload> = {}): Upload => ({
  key: `upload_${++count}`,
  name: "brief.pdf",
  kind: "document",
  size: 245_760,
  caption: "",
  isVoice: false,
  state: "waiting",
  progress: 0,
  failure: null,
  canRetry: false,
  retryAt: null,
  ...more,
});

const observable = <State>(state: State) => {
  const listeners = new Set<(state: State) => void>();
  return {
    getState: () => state,
    subscribe(listener: (state: State) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(next: State) {
      state = next;
      listeners.forEach((listener) => listener(state));
    },
  };
};

/** @param files what each file ID shows. Any other file keeps loading */
export const sampleMedia = (
  files: Record<string, FileView> = {},
  start: { uploads?: Partial<UploadsState>; voice?: VoiceState } = {},
): SampleMedia => {
  const calls: string[] = [];
  const known = new Map(Object.entries(files));
  const viewers = new Map<string, Set<(view: FileView) => void>>();
  const uploads = observable<UploadsState>({
    items: [],
    isAllowed: true,
    pausedUntil: null,
    unsent: 0,
    ...start.uploads,
  });
  const voice = observable<VoiceState>(start.voice ?? { phase: "idle" });
  const call = (name: string) => void calls.push(name);
  return {
    calls,
    setUploads: (change) => uploads.set({ ...uploads.getState(), ...change }),
    setVoice: voice.set,
    setFile(id, view) {
      known.set(id, view);
      viewers.get(id)?.forEach((listener) => listener(view));
    },
    files: {
      takePicture: () => undefined,
      view({ id, available }, listener) {
        listener(available ? (known.get(id) ?? { state: "loading" }) : { state: "unavailable" });
        const all = viewers.get(id) ?? new Set();
        viewers.set(id, all.add(listener));
        return () => void all.delete(listener);
      },
      retry: (id) => call(`retry file ${id}`),
    },
    uploads: {
      getState: uploads.getState,
      subscribe: uploads.subscribe,
      add(selection) {
        const items = selection.map(({ file, caption }) =>
          sampleUpload({ name: file.name, size: file.size, caption: caption ?? "" }),
        );
        uploads.set({ ...uploads.getState(), items: [...uploads.getState().items, ...items] });
        return { keys: items.map(({ key }) => key), refused: [] };
      },
      retry: (key) => call(`retry upload ${key}`),
      cancel(key) {
        call(`cancel ${key}`);
        uploads.set({ ...uploads.getState(), items: uploads.getState().items.filter((item) => item.key !== key) });
      },
      dismissUnsent: () => uploads.set({ ...uploads.getState(), unsent: 0 }),
    },
    voice: {
      getState: voice.getState,
      subscribe: voice.subscribe,
      start: () => call("record"),
      stop: () => call("stop"),
      discard: () => voice.set({ phase: "idle" }),
      send() {
        call("send voice");
        voice.set({ phase: "idle" });
        return "voice";
      },
    },
    destroy: () => call("destroy"),
  };
};
