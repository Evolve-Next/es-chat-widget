import { afterEach, describe, expect, it, vi } from "vitest";

import { fixtureConfigSource } from "../../src/core/config";
import { ensureStylesheet, findEmbedScript, installAssets, readEmbedSettings, start } from "../../src/core/embed";
import { fixtures } from "../../src/dev/fixtures";

const script = (src: string, data: Record<string, string> = {}) => {
  const el = document.createElement("script");
  el.src = src;
  Object.assign(el.dataset, data);
  document.body.append(el);
  return el;
};

/** A stylesheet link already in <head> that has not finished loading (happy-dom fires `load` on insert). */
const pendingLink = (href: string) => {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.append(link);
  return link;
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("readEmbedSettings", () => {
  it("reads t or token and points at the stylesheet beside the script", () => {
    expect(readEmbedSettings(script("https://cdn.easysocial.in/es.chat.min.js?t=abc"))).toEqual({
      token: "abc",
      apiBase: null,
      stylesheetHref: "https://cdn.easysocial.in/es.chat.min.css",
      nudge: false,
    });
    expect(readEmbedSettings(script("https://cdn.msgmaker.in/es.chat.js?token=xyz"))?.stylesheetHref).toBe(
      "https://cdn.msgmaker.in/es.chat.css",
    );
    expect(readEmbedSettings(script("https://cdn.msgmaker.in/es.chat.js?token=xyz"))?.token).toBe("xyz");
  });

  it("returns null without a token", () => {
    expect(readEmbedSettings(script("https://cdn.easysocial.in/es.chat.min.js"))).toBeNull();
  });

  it("reads data-api and the nudge attributes", () => {
    const settings = readEmbedSettings(
      script("https://cdn.easysocial.in/es.chat.min.js?t=a", {
        api: "https://stg-api.e-so.in",
        nudge: "5",
        nudgeText: "Hi!",
      }),
    );
    expect(settings?.apiBase).toBe("https://stg-api.e-so.in");
    expect(settings?.nudge).toEqual({ delayMs: 5000, text: "Hi!" });
  });
});

describe("findEmbedScript", () => {
  it("falls back to the first es.chat script", () => {
    script("https://example.com/other.js");
    const widget = script("https://cdn.easysocial.in/es.chat.min.js?t=a");
    expect(findEmbedScript()).toBe(widget);
  });
});

describe("installAssets", () => {
  it("adds the font and stylesheet once", async () => {
    await installAssets("https://cdn.easysocial.in/es.chat.min.css");
    await installAssets("https://cdn.easysocial.in/es.chat.min.css");
    expect([...document.head.querySelectorAll("link")].map((l) => l.href)).toEqual([
      "https://fonts.googleapis.com/css?family=Roboto:400,500,600",
      "https://cdn.easysocial.in/es.chat.min.css",
    ]);
  });

  it("does not wait for the font", async () => {
    const font = pendingLink("https://fonts.googleapis.com/css?family=Roboto:400,500,600");
    await installAssets("https://cdn.easysocial.in/es.chat.min.css");
    font.dispatchEvent(new Event("error"));
  });
});

describe("ensureStylesheet", () => {
  it("settles when a link already on the page loads or fails", async () => {
    const loads = pendingLink("https://cdn.easysocial.in/es.chat.min.css");
    const loaded = ensureStylesheet(loads.href);
    loads.dispatchEvent(new Event("load"));
    await expect(loaded).resolves.toBeUndefined();

    const fails = pendingLink("https://cdn.easysocial.in/es.chat.css");
    const failed = ensureStylesheet(fails.href);
    fails.dispatchEvent(new Event("error"));
    await expect(failed).rejects.toThrow("Stylesheet failed to load: https://cdn.easysocial.in/es.chat.css");
  });
});

describe("start", () => {
  const settings = {
    token: "default",
    apiBase: null,
    stylesheetHref: "https://cdn.easysocial.in/es.chat.min.css",
    nudge: false as const,
  };

  it("adds the stylesheet and mounts on the body once config loads", async () => {
    const handle = await start(settings, fixtureConfigSource(fixtures));
    expect(handle && document.body.contains(handle.root)).toBe(true);
    expect(document.head.querySelector(`link[href="${settings.stylesheetHref}"]`)).not.toBeNull();
    handle?.destroy();
  });

  it("mounts only after the stylesheet has loaded, so the widget never shows unstyled", async () => {
    const link = pendingLink(settings.stylesheetHref);
    const started = start(settings, fixtureConfigSource(fixtures));
    await flush();
    expect(document.querySelector(".es-chat-container")).toBeNull();

    link.dispatchEvent(new Event("load"));
    const handle = await started;
    expect(handle && document.body.contains(handle.root)).toBe(true);
    handle?.destroy();
  });

  it("logs and mounts nothing when the stylesheet fails to load", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const link = pendingLink(settings.stylesheetHref);
    const started = start(settings, fixtureConfigSource(fixtures));
    link.dispatchEvent(new Event("error"));
    expect(await started).toBeNull();
    expect(error).toHaveBeenCalledWith(`Stylesheet failed to load: ${settings.stylesheetHref}`);
    expect(document.querySelector(".es-chat-container")).toBeNull();
  });

  it("logs the reason and mounts nothing when the token is invalid", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const handle = await start({ ...settings, token: "nope" }, fixtureConfigSource(fixtures));
    expect(handle).toBeNull();
    expect(error).toHaveBeenCalledWith("Token not valid");
    expect(document.querySelector(".es-chat-container")).toBeNull();
  });
});
