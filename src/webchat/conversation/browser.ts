import { socketIoSocket } from "../contract/live-socket";
import { currentPage, firstContact } from "./context";
import type { Exclusive, Ports, SharedStorage } from "./ports";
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
        const changed = (event: StorageEvent) => event.storageArea === storage && listener();
        window.addEventListener("storage", changed);
        return () => window.removeEventListener("storage", changed);
      },
    };
  } catch {
    return null;
  }
};

/** Web Locks; null on a page without them, such as one over http. */
const exclusiveBy = (locks: LockManager | undefined): Exclusive | null =>
  locks
    ? async (name, task) => {
        let result: { value: ReturnType<typeof task> } | undefined;
        try {
          await locks.request(name, () => {
            result = { value: task() };
          });
        } catch (error) {
          // The browser refuses locks here, as in some private windows: go on without
          if (!result) return task();
          throw error;
        }
        return result!.value;
      }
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
        const timer = setTimeout(run, ms);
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
