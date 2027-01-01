import { afterEach, describe, expect, it, vi } from "vitest";

import { findEmbedScript } from "../../../src/core/embed";
import { wireFixtures } from "../../../src/webchat/contract/fixtures";
import { findLoaderScript, readEmbed } from "../../../src/webchat/loader/embed";
import { fixtureSettingsSource } from "../../../src/webchat/loader/settings-source";
import { startWebChat } from "../../../src/webchat/loader/start";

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

it("the page gets its keyboard and scroll listeners and stylesheets back when Web chat is switched off", async () => {
  const added = vi.spyOn(window, "addEventListener");
  const removed = vi.spyOn(window, "removeEventListener");
  const sheetsBefore = document.adoptedStyleSheets.length + document.styleSheets.length;
  let remove: (() => void) | undefined;
  try {
    const host = await startWebChat({
      widgetKey: "default",
      apiBase: location.origin,
      source: fixtureSettingsSource(wireFixtures),
      loadApp: async () => ({
        mountV1(frame) {
          remove = frame.remove;
          return { open() {}, hide() {}, handleKey() {} };
        },
      }),
    });
    expect(document.adoptedStyleSheets.length + document.styleSheets.length).toBe(sheetsBefore + 1);
    host!.shadowRoot!.querySelector<HTMLButtonElement>(".launcher")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    remove!();
    expect(host!.isConnected).toBe(false);
    expect(document.adoptedStyleSheets.length + document.styleSheets.length).toBe(sheetsBefore);
    for (const type of ["scroll", "keydown", "keypress", "keyup"]) {
      const [name, fn, options] = added.mock.calls.find(([event]) => event === type)!;
      if (typeof options === "boolean") expect(removed).toHaveBeenCalledWith(name, fn, options);
      else expect(removed).toHaveBeenCalledWith(name, fn);
    }
  } finally {
    vi.restoreAllMocks();
  }
});

it("measures the launcher box before hiding it and passes it to open", async () => {
  let received: { takeFocus: boolean; from?: DOMRect; hiddenWhenMeasured?: boolean } | undefined;
  const host = await startWebChat({
    widgetKey: "default",
    apiBase: location.origin,
    source: fixtureSettingsSource(wireFixtures),
    loadApp: async () => ({
      mountV1() {
        return {
          open(takeFocus, from) {
            received = { takeFocus, from, hiddenWhenMeasured: from !== undefined && from.width > 0 };
          },
          hide() {},
          handleKey() {},
        };
      },
    }),
  });
  const launcher = host!.shadowRoot!.querySelector<HTMLButtonElement>(".launcher")!;
  const rect = { x: 1138, y: 740, width: 142, height: 60, top: 740, right: 1280, bottom: 800, left: 1138 } as DOMRect;
  vi.spyOn(launcher, "getBoundingClientRect").mockImplementation(() =>
    launcher.hidden ? ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 } as DOMRect) : rect,
  );
  launcher.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(launcher.hidden).toBe(true);
  expect(received?.from).toBe(rect);
  expect(received?.hiddenWhenMeasured).toBe(true);
  vi.restoreAllMocks();
});
