import { afterEach, describe, expect, it, vi } from "vitest";

import { fixtureConfigSource } from "../../src/core/config";
import { findEmbedScript, installAssets, readEmbedSettings, start } from "../../src/core/embed";
import { fixtures } from "../../src/dev/fixtures";

const script = (src: string, data: Record<string, string> = {}) => {
  const el = document.createElement("script");
  el.src = src;
  Object.assign(el.dataset, data);
  document.body.append(el);
  return el;
};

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
  it("adds the font and stylesheet once", () => {
    installAssets("https://cdn.easysocial.in/es.chat.min.css");
    installAssets("https://cdn.easysocial.in/es.chat.min.css");
    expect([...document.head.querySelectorAll("link")].map((l) => l.href)).toEqual([
      "https://fonts.googleapis.com/css?family=Roboto:400,500,600",
      "https://cdn.easysocial.in/es.chat.min.css",
    ]);
  });
});

describe("start", () => {
  const settings = { token: "default", apiBase: null, stylesheetHref: "x.css", nudge: false as const };

  it("mounts on the body once config loads", async () => {
    const handle = await start(settings, fixtureConfigSource(fixtures));
    expect(handle && document.body.contains(handle.root)).toBe(true);
    handle?.destroy();
  });

  it("logs the reason and mounts nothing when the token is invalid", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const handle = await start({ ...settings, token: "nope" }, fixtureConfigSource(fixtures));
    expect(handle).toBeNull();
    expect(error).toHaveBeenCalledWith("Token not valid");
    expect(document.querySelector(".es-chat-container")).toBeNull();
  });
});
