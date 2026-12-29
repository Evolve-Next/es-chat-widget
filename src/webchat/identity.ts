import type { Context } from "./contract";

export interface PendingText {
  id: string;
  text: string;
  context: Context;
  start: boolean;
  failed?: boolean;
  terminal?: boolean;
}
export interface ActiveIdentity {
  secret: string;
  accepted: boolean;
  pending: PendingText[];
}
export interface IdentityState {
  active?: ActiveIdentity;
  revoking: string[];
  lastSound?: string;
}

const empty = (): IdentityState => ({ revoking: [] });
export const scopeKey = (scope: string | undefined, key: string): string =>
  "es.webchat.v1." + (scope ? "business." + encodeURIComponent(scope) : "widget." + encodeURIComponent(key));
const random = (win: Window): string => {
  const values = new Uint8Array(32);
  win.crypto.getRandomValues(values);
  return Array.from(values, (b) => b.toString(16).padStart(2, "0")).join("");
};

/** Storage reads are harmless before contact; every write follows an intentional send or reset of an existing credential.
 * localStorage is already exact-origin scoped. Missing stable scopes on older servers stay isolated by widget key. */
export class IdentityStore {
  private memory: IdentityState = empty();
  private available = true;
  constructor(
    private readonly win: Window,
    readonly key: string,
  ) {}
  get persistent() {
    return this.available;
  }
  read(): IdentityState {
    if (!this.available) return this.memory;
    try {
      const raw = this.win.localStorage.getItem(this.key);
      if (raw === null) return empty();
      const parsed = JSON.parse(raw) as IdentityState;
      if (!Array.isArray(parsed.revoking) || !parsed.revoking.every((x) => typeof x === "string")) return empty();
      if (
        parsed.active &&
        (typeof parsed.active.secret !== "string" ||
          typeof parsed.active.accepted !== "boolean" ||
          !Array.isArray(parsed.active.pending) ||
          !parsed.active.pending.every(
            (p) =>
              typeof p.id === "string" &&
              typeof p.text === "string" &&
              typeof p.start === "boolean" &&
              typeof p.context === "object",
          ))
      )
        return empty();
      return parsed;
    } catch {
      this.available = false;
      return this.memory;
    }
  }
  private write(state: IdentityState) {
    this.memory = state;
    if (!this.available) return;
    try {
      this.win.localStorage.setItem(this.key, JSON.stringify(state));
    } catch {
      this.available = false;
    }
  }
  private async mutate<T>(fn: (state: IdentityState) => T): Promise<T> {
    const task = () => {
      const state = this.read();
      const result = fn(state);
      this.write(state);
      return result;
    };
    const locks = this.win.navigator.locks;
    return locks && this.available ? locks.request(this.key, task) : task();
  }
  queue(text: string, context: Context): Promise<{ secret: string; pending: PendingText }> {
    return this.mutate((state) => {
      const active = (state.active ??= { secret: random(this.win), accepted: false, pending: [] });
      const pending = { id: "cmsg_" + random(this.win), text, context, start: !active.accepted };
      active.pending.push(pending);
      return { secret: active.secret, pending };
    });
  }
  acknowledge(secret: string, id: string): Promise<void> {
    return this.mutate((state) => {
      if (state.active?.secret !== secret) return;
      state.active.accepted = true;
      state.active.pending = state.active.pending.filter((p) => p.id !== id);
    });
  }
  markAccepted(secret: string): Promise<void> {
    return this.mutate((state) => {
      if (state.active?.secret === secret) state.active.accepted = true;
    });
  }
  markFailed(secret: string, id: string, failed: boolean, terminal = false): Promise<void> {
    return this.mutate((state) => {
      if (state.active?.secret !== secret) return;
      const p = state.active.pending.find((x) => x.id === id);
      if (p) {
        p.failed = failed;
        p.terminal = terminal;
      }
    });
  }
  claimSound(id: string): Promise<boolean> {
    if (!this.read().active?.accepted) return Promise.resolve(false);
    return this.mutate((state) => {
      if (!state.active?.accepted || state.lastSound === id) return false;
      state.lastSound = id;
      return true;
    });
  }
  reset(): Promise<string | undefined> {
    return this.mutate((state) => {
      const old = state.active?.secret;
      if (old && !state.revoking.includes(old)) state.revoking.push(old);
      delete state.active;
      delete state.lastSound;
      return old;
    });
  }
  forget(secret: string): Promise<void> {
    return this.mutate((state) => {
      if (state.active?.secret === secret) delete state.active;
    });
  }
  doneRevoking(secret: string): Promise<void> {
    return this.mutate((state) => {
      state.revoking = state.revoking.filter((s) => s !== secret);
    });
  }
}

const bounded = (value: string, limit: number) => Array.from(value).slice(0, limit).join("");
const cleanUrl = (value: string, referrer = false): string | undefined => {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol)) return;
    if (url.username || url.password) return;
    const clean = referrer ? url.origin : url.origin + url.pathname;
    return Array.from(clean).length <= 2048 ? clean : undefined;
  } catch {
    return;
  }
};
export const pageContext = (win: Window): Context => {
  const url = new URL(win.location.href);
  const utm: NonNullable<Context["utm"]> = {};
  for (const key of ["source", "medium", "campaign"] as const) {
    const v = url.searchParams.get("utm_" + key);
    if (v) utm[key] = bounded(v, 200);
  }
  return {
    page_url: cleanUrl(url.href),
    page_title: bounded(win.document.title, 256),
    referrer: cleanUrl(win.document.referrer, true),
    utm,
    device_type: win.matchMedia("(max-width: 767px)").matches ? "mobile" : "desktop",
    language: bounded(win.navigator.language, 64),
    timezone: bounded(Intl.DateTimeFormat().resolvedOptions().timeZone, 64),
  };
};
