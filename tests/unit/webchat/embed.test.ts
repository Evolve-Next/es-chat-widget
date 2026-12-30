import { afterEach, describe, expect, it } from "vitest";

import { findEmbedScript } from "../../../src/core/embed";
import { findLoaderScript, readEmbed } from "../../../src/webchat/loader/embed";

const script = (src: string, data: Record<string, string> = {}) => {
  const element = document.createElement("script");
  element.src = src;
  Object.assign(element.dataset, data);
  document.body.append(element);
  return element;
};

afterEach(() => (document.body.innerHTML = ""));

describe("readEmbed", () => {
  it.each(["https://cdn.easysocial.in", "https://cdn.msgmaker.in"])("loads app.js from %s, which served it", (host) => {
    expect(readEmbed(script(`${host}/webchat/v1/chat.js?x=1#y`, { widgetKey: "wc_1" }), "abc")).toEqual({
      widgetKey: "wc_1",
      apiBase: null,
      appUrl: `${host}/webchat/v1/app.js?v=abc`,
    });
  });

  it("reads data-api, and needs a key", () => {
    const src = "https://cdn.easysocial.in/webchat/v1/chat.js";
    expect(readEmbed(script(src, { widgetKey: "k", api: "https://stg.test" }), "a")?.apiBase).toBe("https://stg.test");
    expect(readEmbed(script(src), "a")).toBeNull();
    expect(readEmbed(script(src, { widgetKey: " " }), "a")).toBeNull();
  });
});

describe("findLoaderScript", () => {
  it("finds its own tag and nobody else's", () => {
    script("https://cdn.easysocial.in/es.chat.min.js?t=a", { widgetKey: "not-ours" });
    expect(findLoaderScript()).toBeNull();
    const own = script("https://cdn.easysocial.in/webchat/v1/chat.js", { widgetKey: "wc_1" });
    expect(findLoaderScript()).toBe(own);
  });

  it("is never taken for the WhatsApp widget's script", () => {
    script("https://cdn.easysocial.in/webchat/v1/chat.js", { widgetKey: "wc_1" });
    expect(findEmbedScript()).toBeNull();
  });
});
