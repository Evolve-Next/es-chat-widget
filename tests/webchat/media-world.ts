/** A tab with files and a microphone, on top of the tabs of `world.ts`. */
import type { Features } from "../../src/webchat/contract/features";
import type { Media } from "../../src/webchat/media";
import { createMedia } from "../../src/webchat/media";
import type { MediaPorts, PutRequest, RecorderEvents } from "../../src/webchat/media/ports";
import type { ApiAnswer, FakeLead } from "./fake-api";
import { routeOf } from "./fake-api";
import type { Tab, TabOptions, World } from "./world";
import { KEY, ORIGIN, seeded } from "./world";

export const pdf = (name: string, size = 1000, type = "application/pdf") => makeFile(name, size, type);
/** Of any size without the memory for it. */
export const makeFile = (name: string, size: number, type: string): File => {
  const file = new File([name], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
};

/** The microphone and recorder of one browser. */
export class FakeVoice {
  /** null: the Visitor has not answered yet. */
  permission: "granted" | "NotAllowedError" | "NotFoundError" | "NotReadableError" | null = "granted";
  supported = ["audio/webm;codecs=opus", "audio/webm"];
  asked = 0;
  /** Microphones in use. */
  open = 0;
  recorderType = "";
  recorderThrows = false;
  /** Bytes per second. */
  rate = 8000;
  events: RecorderEvents | null = null;
  #world: World;
  #answer: (() => void) | null = null;

  constructor(world: World) {
    this.#world = world;
  }

  answer(permission: NonNullable<FakeVoice["permission"]>): void {
    this.permission = permission;
    this.#answer?.();
  }

  port: MediaPorts["voice"] = {
    supports: (type) => this.supported.includes(type),
    openMicrophone: async () => {
      this.asked++;
      if (!this.permission) await new Promise<void>((resolve) => (this.#answer = resolve));
      if (this.permission !== "granted") throw new DOMException("no", this.permission!);
      this.open++;
      let isOpen = true;
      return {
        release: () => {
          if (isOpen) this.open--;
          isOpen = false;
        },
        record: (type, events) => {
          if (this.recorderThrows) throw new DOMException("no", "NotSupportedError");
          this.recorderType = type;
          this.events = events;
          let stopTimer = () => {};
          const tick = () => {
            stopTimer = this.#world.clock.after(1000, () => {
              events.data(makeFile("piece", this.rate, type));
              tick();
            });
          };
          tick();
          return {
            stop: () => {
              stopTimer();
              // As browsers do: the rest comes a moment later
              this.#world.clock.after(5, () => {
                events.data(makeFile("rest", 100, type));
                events.stopped();
              });
            },
          };
        },
      };
    },
  };
}

export class MediaTab {
  tab: Tab;
  media: Media;
  voice: FakeVoice;
  /** `blob:` addresses that are not revoked, with their content. */
  urls = new Map<string, Blob>();
  /** Transfers under way, and the most there ever were. */
  puts = 0;
  mostPuts = 0;
  /** A transfer that makes no progress. */
  stalls = false;
  /** As `stalls`, after this many quarters of the file. */
  stallsAfter: number | null = null;
  /** Requests that outlive the page. */
  keptAlive: string[] = [];
  /** Requests that were given up before their answer. */
  aborted: string[] = [];
  #leaveListeners = new Set<() => void>();
  #world: World;
  #made = 0;

  constructor(world: World, options: TabOptions & { features?: Partial<Features>; connected?: boolean } = {}) {
    this.#world = world;
    this.tab = world.tab(options);
    this.voice = new FakeVoice(world);
    this.media = createMedia({
      apiBase: "https://api.easysocial.in",
      widgetKey: KEY,
      chat: this.tab.chat,
      features: { uploads: true, voice: true, location: true, ...options.features },
      ports: this.#ports(),
    });
  }

  /** Opens the chat and gets a first text accepted. */
  async start(text = "Hello"): Promise<FakeLead> {
    this.tab.chat.open();
    this.tab.chat.send(text);
    await this.#world.advance(1000);
    return this.#world.api.lead;
  }

  /** The page goes away, or into the browser's back/forward cache. */
  leave(): void {
    for (const listener of [...this.#leaveListeners]) listener();
  }

  get uploads() {
    return this.media.uploads.getState().items;
  }

  #ports(): MediaPorts {
    const world = this.#world;
    let bytes = 0;
    const number = world.tabsMade;
    return {
      clock: { now: world.clock.now, after: world.clock.after },
      random: world.random,
      randomBytes: (count) => {
        const next = seeded(number * 65_537 + ++bytes * 257);
        return Uint8Array.from({ length: count }, () => Math.floor(next() * 256));
      },
      fetch: (input, init) => this.#fetch(String(input), init ?? {}),
      put: (request) => this.#put(request),
      page: {
        onLeave: (listener) => {
          this.#leaveListeners.add(listener);
          return () => void this.#leaveListeners.delete(listener);
        },
      },
      voice: this.voice.port,
      urls: {
        create: (content) => {
          const url = `blob:${ORIGIN}/${++this.#made}`;
          this.urls.set(url, content);
          return url;
        },
        revoke: (url) => {
          if (!this.urls.delete(url)) world.api.violations.push(`${url} is revoked twice`);
        },
      },
    };
  }

  #fetch(address: string, init: RequestInit): Promise<Response> {
    const world = this.#world;
    const { pathname, search } = new URL(address);
    const method = init.method ?? "GET";
    if (init.credentials !== "omit") world.api.violations.push(`${address}: cookies`);
    if (init.cache !== "no-store") world.api.violations.push(`${address}: may be cached`);
    if (init.keepalive) this.keptAlive.push(routeOf({ method, path: pathname }));
    const fault = world.takeFault(routeOf({ method, path: pathname }));
    const headers = Object.fromEntries(
      Object.entries(init.headers as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value]),
    );
    return new Promise((resolve, reject) => {
      const fail = () => reject(new TypeError("Failed to fetch"));
      init.signal?.addEventListener("abort", () => {
        this.aborted.push(routeOf({ method, path: pathname }));
        fail();
      });
      if (!this.tab.online || !world.isUp) return void world.clock.after(1, fail);
      if (fault === "request") return void world.clock.after(world.latency(), fail);
      world.clock.after(world.latency(), () => {
        const body = init.body ? { body: JSON.parse(init.body as string) as unknown } : {};
        const answer = world.api.handle({ method, path: pathname + search, headers, origin: ORIGIN, ...body });
        world.clock.after(world.latency(), () => (fault === "response" ? fail() : resolve(asResponse(answer))));
      });
    });
  }

  async #put({ url, headers, body, onProgress, signal }: PutRequest): Promise<number> {
    const world = this.#world;
    this.mostPuts = Math.max(this.mostPuts, ++this.puts);
    const fault = world.takeFault("PUT storage");
    const status = await new Promise<number>((resolve) => {
      signal.addEventListener("abort", () => resolve(0));
      const step = (part: number) => {
        if (part - 1 === this.stallsAfter) return;
        world.clock.after(world.latency(), () => {
          if (signal.aborted) return;
          if (!this.tab.online || (fault === "request" && part === 3)) return resolve(0);
          if (part <= 4) {
            onProgress((body.size * part) / 4);
            return step(part + 1);
          }
          const answer = world.api.files.put(url, headers, body.size);
          resolve(fault === "response" ? 0 : answer);
        });
      };
      if (!this.stalls) step(1);
    });
    this.puts--;
    return status;
  }
}

const asResponse = ({ status, body, file }: ApiAnswer) =>
  ({
    ok: status < 300,
    status,
    headers: new Headers(file ? { "Content-Type": file.type } : {}),
    json: async () => body,
    blob: async () => new Blob([file?.content ?? ""], { type: file?.type ?? "" }),
  }) as unknown as Response;
