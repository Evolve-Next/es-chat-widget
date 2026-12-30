import { socketIoSocket } from "../contract/live-socket";
import { currentPage, firstContact } from "./context";
import type { Exclusive, Ports, SharedStorage } from "./ports";
import { STORAGE_PREFIX } from "./store";
import { turnstileChallenge } from "./turnstile";

const sharedStorage = (window: Window): SharedStorage | null => {
  try {
    // Reading the property alone throws where the browser blocks storage
    const storage = window.localStorage;
    if (!storage) return null;
    return {
      get: (key) => storage.getItem(key),
      set: (key, value) => storage.setItem(key, value),
      remove: (key) => storage.removeItem(key),
      keys: () =>
        Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key) => key !== null),
      onChange(listener) {
        // Fires for what other tabs write, never for our own
        const changed = ({ storageArea, key }: StorageEvent) => {
          // No key: everything was cleared
          if (storageArea === storage && (key === null || key.startsWith(STORAGE_PREFIX))) listener(key);
        };
        window.addEventListener("storage", changed);
        return () => window.removeEventListener("storage", changed);
      },
    };
  } catch {
    return null;
  }
};

/** A write to localStorage reaches the other tabs a moment later: in Firefox, later than the news of a free lock. */
const STORAGE_LAG_MS = 100;

/** Web Locks; null on a page without them, such as one over http. */
const exclusiveBy = (locks: LockManager | undefined): Exclusive | null =>
  locks
    ? (name, task) =>
        new Promise((resolve, reject) => {
          let hasRun = false;
          const run = () => {
            hasRun = true;
            try {
              resolve(task());
            } catch (error) {
              reject(error);
            }
          };
          locks
            .request(name, () => {
              run();
              // Our caller goes on at once. The next tab waits until it can read what we wrote
              return new Promise<void>((release) => setTimeout(release, STORAGE_LAG_MS));
            })
            // The browser refuses locks here, as in some private windows: go on without
            .catch(() => {
              if (!hasRun) run();
            });
        })
    : null;

const listen = (target: EventTarget, names: string[], listener: () => void) => {
  for (const name of names) target.addEventListener(name, listener);
  return () => {
    for (const name of names) target.removeEventListener(name, listener);
  };
};

/** What a conversation needs, from a real browser. */
export const browserPorts = (options: {
  apiBase: string;
  widgetKey: string;
  window?: Window & typeof globalThis;
}): Ports => {
  const { apiBase, widgetKey, window: view = window } = options;
  const { document, navigator } = view;
  return {
    clock: {
      now: () => Date.now(),
      after(ms, run) {
        // `setTimeout` keeps 32 bits: a wait that was over long ago would become one of days
        const timer = setTimeout(run, Math.max(ms, 0));
        return () => clearTimeout(timer);
      },
    },
    random: Math.random,
    randomBytes: (count) => view.crypto.getRandomValues(new Uint8Array(count)),
    storage: sharedStorage(view),
    exclusive: exclusiveBy(navigator.locks),
    page: {
      state: () => ({ visible: document.visibilityState === "visible", online: navigator.onLine !== false }),
      onChange(listener) {
        const stops = [
          listen(document, ["visibilitychange"], listener),
          listen(view, ["online", "offline", "pageshow"], listener),
        ];
        return () => stops.forEach((stop) => stop());
      },
      onLeave: (listener) => listen(view, ["pagehide"], listener),
      firstContact: () => firstContact(view),
      current: () => currentPage(view),
    },
    fetch: (input, init) => view.fetch(input, init),
    openSocket: socketIoSocket(apiBase, widgetKey),
    challenge: turnstileChallenge(document),
  };
};
