import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createConversation } from "../../../../src/webchat/conversation";
import { browserPorts } from "../../../../src/webchat/conversation/browser";
import { currentPage, firstContact } from "../../../../src/webchat/conversation/context";
import { turnstileChallenge } from "../../../../src/webchat/conversation/turnstile";
import { problem } from "../../../webchat/fake-api";

/** Only what the context reads. */
const page = (options: {
  url: string;
  landing?: string;
  referrer?: string;
  title?: string;
  touch?: boolean;
  width?: number;
}) =>
  ({
    location: { href: options.url },
    document: { title: options.title ?? " Plans and Pricing ", referrer: options.referrer ?? "" },
    navigator: { language: "en-IN" },
    performance: { getEntriesByType: () => (options.landing ? [{ name: options.landing }] : []) },
    matchMedia: () => ({ matches: options.touch ?? false }),
    screen: { width: options.width ?? 1280, height: 900 },
  }) as unknown as Window;

const wire = (context: unknown) => JSON.parse(JSON.stringify(context)) as Record<string, unknown>;

describe("what the API learns about the page", () => {
  /** Newer than the pinned copy, which leaves unknown fields open. */
  const PAGE_URL = /^https?:\/\/[^?#]{1,2040}$/;

  it("first contact: landing page and referrer without query and fragment, and the campaign", () => {
    const context = wire(
      firstContact(
        page({
          url: "https://user:pass@example.com/pricing?utm_source=google&utm_medium=cpc&utm_campaign=summer_sale&email=a%40b.c#buy",
          referrer: "https://google.com/search?q=private#x",
        }),
      ),
    );
    expect(context).toEqual({
      landing_page_url: "https://example.com/pricing",
      referrer: "https://google.com/search",
      utm: { source: "google", medium: "cpc", campaign: "summer_sale" },
      device_type: "desktop",
    });
    expect(context.landing_page_url).toMatch(PAGE_URL);
    expect(problem("VisitorContext", context)).toBeNull();
  });

  it("a site that has moved on without a page load: still the page where the Visitor landed", () => {
    const context = wire(
      firstContact(page({ url: "https://example.com/cart", landing: "https://example.com/?utm_source=mail" })),
    );
    expect(context).toMatchObject({ landing_page_url: "https://example.com/", utm: { source: "mail" } });
  });

  it("later messages: only where the Visitor is now", () => {
    const context = wire(currentPage(page({ url: "https://example.com/cart?coupon=X&utm_source=mail" })));
    expect(Object.keys(context).sort()).toEqual(["language", "page_title", "page_url", "timezone"]);
    expect(context.page_url).toBe("https://example.com/cart");
  });

  it("stays within the limits of the contract, and leaves out what it does not know", () => {
    const here = page({
      url: `https://example.com/${"a".repeat(3000)}?utm_source=${"é".repeat(400)}&utm_term=`,
      referrer: "android-app://com.example",
      title: "😀".repeat(400),
    });
    const context = wire({ ...currentPage(here), ...firstContact(here) });
    expect(problem("VisitorContext", context)).toBeNull();
    expect(context).not.toHaveProperty("page_url");
    expect(context).not.toHaveProperty("landing_page_url");
    expect(context).not.toHaveProperty("referrer");
    expect([...(context.page_title as string)]).toHaveLength(300);
  });

  it.each([
    [390, "mobile"],
    [820, "tablet"],
  ])("a touch screen %i pixels wide is a %s", (width, expected) => {
    expect(firstContact(page({ url: "https://example.com/", touch: true, width })).device_type).toBe(expected);
  });
});

describe("in a browser", () => {
  const options = { apiBase: "https://api.easysocial.in", widgetKey: "wc_7kP9mX2q" };
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("starts without writing or requesting anything", () => {
    const fetched = vi.spyOn(window, "fetch");
    const chat = createConversation({ ...options, ports: browserPorts(options) });
    expect(chat.getState()).toMatchObject({ phase: "welcome", isMemoryOnly: false });
    expect(localStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    expect(fetched).not.toHaveBeenCalled();
    chat.destroy();
  });

  it("works where reading localStorage throws", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    const chat = createConversation({ ...options, ports: browserPorts(options) });
    expect(chat.getState().isMemoryOnly).toBe(true);
    chat.destroy();
  });

  it("makes random bytes from the browser's cryptographic source", () => {
    const source = vi.spyOn(window.crypto, "getRandomValues");
    expect(browserPorts(options).randomBytes(32)).toHaveLength(32);
    expect(source).toHaveBeenCalledOnce();
  });

  it("a wait that was over long ago ends at once: browsers would make days of it", () => {
    const timer = vi.spyOn(globalThis, "setTimeout").mockReturnValue(0 as never);
    browserPorts(options).clock.after(30_000 - Date.now(), () => {});
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 0);
    timer.mockRestore();
  });

  it("goes on without a lock where the browser refuses one", async () => {
    const locks = { request: async () => Promise.reject(new DOMException("no", "SecurityError")) };
    const view = Object.create(window, { navigator: { value: { locks, onLine: true } } }) as typeof window;
    await expect(browserPorts({ ...options, window: view }).exclusive!("name", () => 7)).resolves.toBe(7);
  });

  it("keeps the lock until the other tabs can read what was written, without making its own caller wait", async () => {
    vi.useFakeTimers();
    let isFree = false;
    const locks = { request: async (_name: string, held: () => Promise<void>) => held().then(() => (isFree = true)) };
    const view = Object.create(window, { navigator: { value: { locks, onLine: true } } }) as typeof window;
    await expect(browserPorts({ ...options, window: view }).exclusive!("name", () => 7)).resolves.toBe(7);
    expect(isFree).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(isFree).toBe(true);
    vi.useRealTimers();
  });

  it("stops listening when it is told to", () => {
    const { page: port, storage } = browserPorts(options);
    const listener = vi.fn();
    const stops = [port.onChange(listener), port.onLeave(listener), storage!.onChange(listener)];
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new StorageEvent("storage", { key: "es-webchat:x", storageArea: localStorage }));
    expect(listener).toHaveBeenCalledTimes(4);
    stops.forEach((stop) => stop());
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new StorageEvent("storage", { key: "es-webchat:x", storageArea: localStorage }));
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it("hears only of its own keys, and of a storage that was cleared", () => {
    const listener = vi.fn();
    const stop = browserPorts(options).storage!.onChange(listener);
    for (const key of ["cart", "webchat:x", "es-webcha"]) {
      window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
    }
    window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: sessionStorage }));
    expect(listener).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: localStorage }));
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("Turnstile", () => {
  type Options = Record<string, unknown> & { callback(token: string): void; "error-callback"(): boolean };
  /** Scripts that were added. They stay out of the document, where happy-dom would call them loaded at once. */
  let added: HTMLScriptElement[] = [];
  const script = () => added.at(-1);
  let options: Options;
  const render = (_: HTMLElement, given: unknown) => {
    options = given as Options;
    return "widget-1";
  };
  const turnstile = { render: vi.fn(render), remove: vi.fn() };
  /** The script arrives. */
  const load = () => {
    window.turnstile = turnstile as unknown as NonNullable<Window["turnstile"]>;
    script()!.dispatchEvent(new Event("load"));
  };
  beforeEach(() => {
    added = [];
    vi.spyOn(document.head, "append").mockImplementation((node) => void added.push(node as HTMLScriptElement));
  });
  afterEach(() => {
    delete window.turnstile;
    vi.restoreAllMocks();
    turnstile.render.mockReset().mockImplementation(render);
    turnstile.remove.mockReset();
    vi.useRealTimers();
  });

  it("is not on the page before a check, and leaves no element after it", async () => {
    const challenge = turnstileChallenge(document);
    expect(added).toEqual([]);
    const before = document.body.children.length;
    const proof = challenge("site-key");
    expect(script()!.src).toBe("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
    load();
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalled());
    expect(options).toMatchObject({ sitekey: "site-key", retry: "never", "refresh-expired": "never" });
    options.callback("0.token");
    await expect(proof).resolves.toBe("0.token");
    expect("turnstile" in window).toBe(false);
    expect(turnstile.remove).toHaveBeenCalledWith("widget-1");
    expect(document.body.children).toHaveLength(before);

    const second = challenge("site-key");
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(2));
    options.callback("0.other");
    await expect(second).resolves.toBe("0.other");
    expect(added).toHaveLength(1);
  });

  it("rejects when the script is blocked, and loads it again the next time", async () => {
    const challenge = turnstileChallenge(document);
    const blocked = challenge("site-key");
    script()!.dispatchEvent(new Event("error"));
    await expect(blocked).rejects.toThrow("could not be loaded");
    const again = challenge("site-key");
    expect(added).toHaveLength(2);
    load();
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalled());
    expect(options["error-callback"]()).toBe(true);
    await expect(again).rejects.toThrow("failed");
  });

  it("rejects when it throws, and when it never answers", async () => {
    window.turnstile = turnstile as unknown as NonNullable<Window["turnstile"]>;
    turnstile.render.mockImplementationOnce(() => {
      throw new Error("bad key");
    });
    await expect(turnstileChallenge(document)("site-key")).rejects.toThrow("bad key");
    vi.useFakeTimers();
    const silent = turnstileChallenge(document)("site-key").catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(silent).resolves.toContain("did not answer");
  });

  it("a script that arrives after the time limit puts nothing on the page", async () => {
    vi.useFakeTimers();
    const before = document.body.children.length;
    const slow = turnstileChallenge(document)("site-key").catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(30_000);
    await slow;
    load();
    await vi.advanceTimersByTimeAsync(1000);
    expect(turnstile.render).not.toHaveBeenCalled();
    expect(document.body.children).toHaveLength(before);
  });
});
