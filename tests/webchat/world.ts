/** Browser tabs, their storage, their clock and their network, for tests of the conversation with the fake API. */
import type { VisitorContext, VisitorFrame } from "../../src/webchat/contract/visitor";
import { NO_ANSWER, readFailure } from "../../src/webchat/contract/visitor";
import type { Conversation, ConversationState, Ports } from "../../src/webchat/conversation";
import { createConversation } from "../../src/webchat/conversation";
import type { SocketEvents } from "../../src/webchat/conversation/ports";
import type { ApiAnswer, ApiRequest, ServerSocket } from "./fake-api";
import { FakeApi } from "./fake-api";

export const ORIGIN = "https://example.com";
export const KEY = "wc_7kP9mX2q";
/** How the names in the storage begin, for the API of this world. */
export const STORED = "es-webchat:https%3A%2F%2Fapi.easysocial.in:";
export const START = Date.parse("2026-12-29T10:30:00Z");

/** Numbers that look random and are the same for the same seed (mulberry32). */
export const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

/** Lets everything that waits for no clock finish. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

export class FakeClock {
  time = START;
  /** How many timers ran: shows a loop that never rests. */
  ran = 0;
  #timers = new Set<{ at: number; order: number; run: () => void }>();
  #order = 0;

  now = () => this.time;

  after = (ms: number, run: () => void) => {
    const timer = { at: this.time + Math.max(ms, 0), order: this.#order++, run };
    this.#timers.add(timer);
    return () => void this.#timers.delete(timer);
  };

  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      await settle();
      const [next] = [...this.#timers].sort((a, b) => a.at - b.at || a.order - b.order);
      if (!next || next.at > end) break;
      this.#timers.delete(next);
      this.time = Math.max(this.time, next.at);
      this.ran++;
      next.run();
    }
    this.time = end;
  }

  /** The device slept, or nobody looked for days: time passes and no timer runs until now. */
  skip(ms: number): void {
    this.time += ms;
  }
}

/** How long an event takes in the API until it counts. With its socket closed by then, it is dropped (measured). */
const HANDLING_MS = 20;

/** `STORAGE_LAG_MS` of `browser.ts`. */
const LOCK_HELD_MS = 100;

type Fault = { route: string; what: "request" | "response" };

export interface WorldOptions {
  random?: () => number;
  /** One way, in milliseconds. */
  latency?: () => number;
  locks?: boolean;
  /** How long a tab reads the old value after another one wrote, in milliseconds. */
  storageLag?: number;
}

export class World {
  clock = new FakeClock();
  api = new FakeApi({ now: this.clock.now, keys: [KEY], origins: [ORIGIN] });
  storage = new Map<string, string>();
  tabs: Tab[] = [];
  tabsMade = 0;
  /** Web sockets and long-polling both fail when false. */
  socketsWork = true;
  /** The API is unreachable for everybody when false. */
  isUp = true;
  random: () => number;
  latency: () => number;
  locks: boolean;
  /** The website filled the storage: nothing more can be written, by any tab. */
  isFull = false;
  storageLag: number;
  /** What each key had before, for the tabs that do not know better yet. */
  #writes: { key: string; before: string | null; at: number; by: Tab }[] = [];
  #faults: Fault[] = [];

  constructor(options: WorldOptions = {}) {
    this.random = options.random ?? (() => 0);
    this.latency = options.latency ?? (() => 10);
    this.locks = options.locks ?? true;
    this.storageLag = options.storageLag ?? 0;
  }

  /** Hears of every change in the storage, for a trace. */
  onWrite: (by: Tab, key: string, value: string | null) => void = () => {};

  write(by: Tab, key: string, value: string | null): void {
    this.onWrite(by, key, value);
    // As in Chrome, what one task writes arrives piece by piece, in its order
    const at = this.storageLag ? Math.max(this.clock.time, (this.#writes.at(-1)?.at ?? 0) + 1) : this.clock.time;
    if (this.storageLag) this.#writes.push({ key, before: this.storage.get(key) ?? null, at, by });
    if (value === null) this.storage.delete(key);
    else this.storage.set(key, value);
    for (const tab of this.tabs) if (tab !== by) tab.storageChanged(key, at - this.clock.time + this.storageLag);
  }

  /** Runs `task` when the lock is free, and frees it once every tab can read what the task wrote, as `browser.ts` does. */
  lock(name: string, run: (task: () => void, ms: number) => void, task: () => void): void {
    run(
      () => {
        if ((this.#freeAt.get(name) ?? 0) > this.clock.time) return this.lock(name, run, task);
        // Without a lag it is free at once, whatever a test does to the clock
        if (this.storageLag) this.#freeAt.set(name, this.clock.time + LOCK_HELD_MS);
        task();
      },
      Math.max(this.latency() / 5, (this.#freeAt.get(name) ?? 0) - this.clock.time),
    );
  }
  #freeAt = new Map<string, number>();

  /** What `tab` sees: its own writes at once, and what came after them once it had time to arrive. */
  read(tab: Tab, key: string): string | null {
    let value = this.storage.get(key) ?? null;
    for (const { before, at, by } of this.#writes.filter((write) => write.key === key).reverse()) {
      if (by === tab || at + this.storageLag <= this.clock.time) break;
      value = before;
    }
    return value;
  }

  keys(tab: Tab): string[] {
    const all = new Set([...this.storage.keys(), ...this.#writes.map(({ key }) => key)]);
    return [...all].filter((key) => this.read(tab, key) !== null);
  }

  /** The website clears everything. `by` is the tab in which it does: only the others hear of it. */
  clearStorage(by: Tab): void {
    this.storage.clear();
    for (const tab of this.tabs) if (tab !== by) tab.storageChanged(null);
  }

  tab(options: TabOptions = {}): Tab {
    const tab = new Tab(this, options);
    this.tabs.push(tab);
    return tab;
  }

  /** The next request to `route` never arrives, or its answer gets lost on the way back. */
  lose(what: Fault["what"], route: string, times = 1): void {
    for (let index = 0; index < times; index++) this.#faults.push({ what, route });
  }

  /** From here on nothing goes wrong: neither what was planned with `lose`, nor what the API was told to refuse. */
  heal(): void {
    this.#faults = [];
    this.api.refuseNothing();
    this.isUp = this.socketsWork = true;
  }

  takeFault(route: string): Fault["what"] | null {
    const index = this.#faults.findIndex((fault) => fault.route === route);
    return index === -1 ? null : this.#faults.splice(index, 1)[0]!.what;
  }

  advance = (ms: number) => this.clock.advance(ms);
}

export interface TabOptions {
  /** `blocked`: no access at all. `full`: reading works, writing throws. */
  storage?: "works" | "blocked" | "full";
  widgetKey?: string;
  /** What the API told in the settings. */
  scope?: string;
  origin?: string;
  landing?: VisitorContext;
  challenge?: Ports["challenge"];
  autostart?: boolean;
}

export class Tab {
  chat!: Conversation;
  /** Every state that was announced, oldest first. */
  states: ConversationState[] = [];
  alerts = 0;
  visible = true;
  online = true;
  /** Frames that this tab sent on its sockets. */
  frames: (VisitorFrame & { at: number; socket: number })[] = [];
  socketsOpened = 0;
  socketsOpen = 0;
  /** The most that were open at the same time. */
  socketsMost = 0;
  landing: VisitorContext;
  current: VisitorContext = { page_url: "https://example.com/products/chair", page_title: "Office Chair" };
  challenges: string[] = [];

  /** Makes this tab's random numbers its own. */
  #number: number;
  #world: World;
  #options: TabOptions;
  /** Rises with each page load: what an older page still had under way reaches nobody. */
  #page = 0;
  #isSuspended = false;
  get widgetKey(): string {
    return this.#options.widgetKey ?? KEY;
  }
  #waiting: (() => void)[] = [];
  #pageListeners = new Set<() => void>();
  #leaveListeners = new Set<() => void>();
  #storageListeners = new Set<(key: string | null) => void>();
  #closers = new Set<() => void>();
  /** Requests without an answer yet. */
  #aborts = new Set<() => void>();

  constructor(world: World, options: TabOptions) {
    this.#world = world;
    this.#number = ++world.tabsMade;
    this.#options = options;
    this.landing = options.landing ?? { page_url: "https://example.com/pricing", page_title: "Plans and Pricing" };
    this.#load();
  }

  get state(): ConversationState {
    return this.chat.getState();
  }

  /** Texts on the screen, with the state of the Visitor's own that are not accepted. */
  get texts(): string[] {
    return this.state.items.map(({ content, status }) => {
      const text = content.type === "text" ? content.text : content.type;
      return status === "sending" || status === "failed" ? `${text} (${status})` : text;
    });
  }

  show(): void {
    this.visible = true;
    this.#pageChanged();
  }
  hide(): void {
    this.visible = false;
    this.#pageChanged();
  }
  goOffline(): void {
    this.online = false;
    this.#pageChanged();
    for (const close of [...this.#closers]) close();
  }
  goOnline(): void {
    this.online = true;
    this.#pageChanged();
  }

  /** @param options what the page is embedded with from now on */
  reload(options: TabOptions = {}): void {
    this.close();
    this.#options = { ...this.#options, ...options };
    this.#world.tabs.push(this);
    this.#load();
  }

  /** @param crashed the browser gave the page no chance to say goodbye */
  close(crashed = false): void {
    if (!crashed) this.#leave();
    this.#aborts.clear();
    for (const close of [...this.#closers]) close();
    this.#page++;
    this.#isSuspended = false;
    this.#waiting = [];
    for (const listeners of [this.#pageListeners, this.#leaveListeners, this.#storageListeners]) listeners.clear();
    this.socketsOpen = 0;
    this.#world.tabs = this.#world.tabs.filter((tab) => tab !== this);
  }

  #leave(): void {
    for (const listener of [...this.#leaveListeners]) listener();
    // Chromium ends the requests of a page that goes, and what waits for them still runs
    for (const abort of this.#aborts) abort();
  }

  /**
   * The browser freezes the page: nothing in it runs, until `resume`.
   *
   * @param isLeaving the Visitor goes to another page, and may come back to this one
   */
  suspend(isLeaving = false): void {
    if (isLeaving) this.#leave();
    this.visible = false;
    this.#isSuspended = true;
  }
  /** What waited runs first, before the page hears that it can be seen again. */
  resume(): void {
    this.#isSuspended = false;
    for (const run of this.#waiting.splice(0)) run();
    this.show();
  }

  storageChanged(key: string | null, ms = 0): void {
    this.#later(Math.max(ms, 1), () => {
      for (const listener of [...this.#storageListeners]) listener(key);
    });
  }

  #pageChanged(): void {
    for (const listener of [...this.#pageListeners]) listener();
  }

  #load(): void {
    this.states = [];
    this.chat = createConversation({
      apiBase: "https://api.easysocial.in",
      widgetKey: this.#options.widgetKey ?? KEY,
      scope: this.#options.scope,
      ports: this.#ports(),
      onAlert: () => this.alerts++,
    });
    this.chat.subscribe((state) => this.states.push(state));
  }

  /** On the clock of the world, as long as `page` lives and is not frozen. */
  #later(ms: number, run: () => void, page = this.#page): () => void {
    let isCancelled = false;
    const cancel = this.#world.clock.after(ms, () => {
      if (page !== this.#page) return;
      const go = () => {
        if (!isCancelled) run();
      };
      if (this.#isSuspended) this.#waiting.push(go);
      else go();
    });
    return () => {
      isCancelled = true;
      cancel();
    };
  }

  /** Belong to the page that is loading now. Once it is gone, nothing it starts happens any more. */
  #ports(): Ports {
    const world = this.#world;
    const page = this.#page;
    const { storage: mode = "works", origin = ORIGIN } = this.#options;
    const listen =
      <T>(listeners: Set<T>) =>
      (listener: T) => {
        if (page === this.#page) listeners.add(listener);
        return () => void listeners.delete(listener);
      };
    let bytes = 0;
    return {
      clock: { now: world.clock.now, after: (ms, run) => this.#later(ms, run, page) },
      random: world.random,
      randomBytes: (count) => {
        const next = seeded((this.#page + 1) * 7919 + this.#number * 104_729 + ++bytes * 31 + world.clock.time);
        return Uint8Array.from({ length: count }, () => Math.floor(next() * 256));
      },
      storage:
        mode === "blocked"
          ? null
          : {
              get: (key) => world.read(this, key),
              set: (key, value) => {
                if (mode === "full" || world.isFull) throw new Error("QuotaExceededError");
                world.write(this, key, value);
              },
              remove: (key) => {
                if (world.read(this, key) !== null) world.write(this, key, null);
              },
              keys: () => world.keys(this),
              onChange: listen(this.#storageListeners),
            },
      exclusive: world.locks
        ? (name, task) =>
            new Promise((resolve) =>
              world.lock(
                name,
                (run, ms) => void this.#later(ms, run, page),
                () => resolve(task()),
              ),
            )
        : null,
      page: {
        state: () => ({ visible: this.visible, online: this.online }),
        onChange: listen(this.#pageListeners),
        onLeave: listen(this.#leaveListeners),
        firstContact: () => this.landing,
        current: () => this.current,
      },
      fetch: (input, init) =>
        page === this.#page ? this.#fetch(String(input), init ?? {}, origin) : new Promise(() => {}),
      openSocket: (secret, events) =>
        page === this.#page ? this.#openSocket(secret, events, origin) : { send() {}, close() {} },
      challenge: (siteKey) => {
        this.challenges.push(siteKey);
        const solve =
          this.#options.challenge ??
          (async () => {
            const proof = `0.proof-${world.api.proofs.size}`;
            world.api.proofs.add(proof);
            return proof;
          });
        return solve(siteKey);
      },
    };
  }

  #fetch(address: string, init: RequestInit, origin: string): Promise<Response> {
    const world = this.#world;
    const page = this.#page;
    const url = new URL(address);
    const method = init.method ?? "GET";
    const route = `${method} ${url.pathname.replace("/api/v1/webchat", "")}`;
    const headers = Object.fromEntries(
      Object.entries(init.headers as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value]),
    );
    const request: ApiRequest = {
      method,
      path: url.pathname + url.search,
      headers,
      origin,
      ...(init.body ? { body: JSON.parse(init.body as string) as unknown } : {}),
    };
    return new Promise((resolve, reject) => {
      const fail = () => reject(new TypeError("Failed to fetch"));
      this.#aborts.add(fail);
      init.signal?.addEventListener("abort", fail);
      if (!this.online || !world.isUp) return void this.#later(1, fail);
      const fault = world.takeFault(route);
      if (fault === "request") return void this.#later(world.latency(), fail);
      // The request is on its way: it arrives, whatever becomes of the page
      world.clock.after(world.latency(), () => {
        const answer = world.api.handle(request);
        const deliver = () => (fault === "response" ? fail() : resolve(asResponse(answer)));
        this.#later(world.latency(), deliver, page);
      });
    });
  }

  #openSocket(secret: string, events: SocketEvents, origin: string) {
    const world = this.#world;
    const page = this.#page;
    let server: ServerSocket | null = null;
    let isClosed = false;
    const number = ++this.socketsOpened;
    this.socketsMost = Math.max(this.socketsMost, ++this.socketsOpen);
    /** Frames of one connection arrive in order. */
    let arrives = 0;
    const deliver = (run: () => void) => {
      arrives = Math.max(arrives, world.clock.time + world.latency());
      const arrive = () => {
        if (!isClosed) run();
      };
      this.#later(arrives - world.clock.time, arrive, page);
    };
    /** What this side says arrives in order too, with the end of the socket as the last. */
    let leaves = 0;
    const tell = (run: () => void) => {
      leaves = Math.max(leaves, world.clock.time + world.latency());
      world.clock.after(leaves - world.clock.time, run);
    };
    const end = (byServer: boolean) => {
      this.#closers.delete(drop);
      server?.close();
      server = null;
      if (this.online || !isClosed) deliver(() => events.lost(byServer));
    };
    const drop = () => end(false);
    world.clock.after(world.latency(), () => {
      if (isClosed || page !== this.#page) return;
      if (!world.socketsWork || !world.isUp || !this.online) return deliver(() => events.refused(NO_ANSWER));
      const inbox: (() => void)[] = [];
      const auth = { widget_key: this.#options.widgetKey ?? KEY, visitor_secret: secret };
      const result = world.api.connect(auth, origin, {
        frame: (frame) => (server ? deliver(() => events.frame(frame)) : inbox.push(() => events.frame(frame))),
        closed: end,
      });
      if (!("receive" in result)) {
        const { data } = result as { data: { status: number } };
        return deliver(() => events.refused(readFailure(data.status, data)));
      }
      server = result as ServerSocket;
      this.#closers.add(drop);
      deliver(() => events.connected());
      for (const run of inbox) deliver(run);
    });
    return {
      send: (frame: VisitorFrame) => {
        this.frames.push({ ...frame, at: world.clock.time, socket: number });
        const to = server;
        tell(() => void world.clock.after(HANDLING_MS, () => to?.receive(frame)));
      },
      close: () => {
        if (isClosed) return;
        isClosed = true;
        this.socketsOpen--;
        this.#closers.delete(drop);
        const from = server;
        server = null;
        tell(() => from?.close());
      },
    };
  }
}

const asResponse = ({ status, body }: ApiAnswer) =>
  ({ ok: status < 300, status, headers: new Headers(), json: async () => body }) as unknown as Response;
