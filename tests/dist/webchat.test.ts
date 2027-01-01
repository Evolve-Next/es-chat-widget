// Guards what Web chat puts on the CDN, and that it leaves the WhatsApp widget's files alone. Run after `npm run build`.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url);
const hosting = new URL("hosting/", root);
const read = (file: string) => readFileSync(new URL(file, hosting));
const LIVE_FILES = ["es.chat.css", "es.chat.js", "es.chat.min.css", "es.chat.min.js"];
const WEBCHAT_FILES = ["webchat/v1/app.js", "webchat/v1/chat.js"];

const filesIn = (folder: URL) =>
  (readdirSync(folder, { recursive: true, withFileTypes: true }) ?? [])
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll("//", "/").slice(folder.pathname.length))
    .sort();

describe.runIf(existsSync(hosting))("hosting folder", () => {
  it("is what Firebase publishes", () => {
    const { hosting: config } = JSON.parse(readFileSync(new URL("firebase.json", root), "utf8")) as {
      hosting: { public: string };
    };
    expect(config.public).toBe("hosting");
  });

  it("holds the four live files and the two Web chat files, and no source map", () => {
    expect(filesIn(hosting)).toEqual([...LIVE_FILES, ...WEBCHAT_FILES]);
    for (const file of WEBCHAT_FILES) expect(read(file).toString()).not.toContain("sourceMappingURL");
  });

  it("serves the four live files byte for byte as built, at the root", () => {
    for (const file of LIVE_FILES) {
      expect(read(file).equals(readFileSync(new URL(`dist/${file}`, root))), file).toBe(true);
    }
  });

  it("gives every file the headers the live files have", () => {
    const { hosting: config } = JSON.parse(readFileSync(new URL("firebase.json", root), "utf8")) as {
      hosting: { headers: unknown; redirects: unknown; ignore: unknown };
    };
    expect(config.headers).toEqual([
      {
        source: "**/*.@(js|css)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
    ]);
  });
});

describe.runIf(existsSync(hosting))("Web chat files", () => {
  const loader = () => read("webchat/v1/chat.js").toString();
  const app = () => read("webchat/v1/app.js").toString();

  it("carry a banner with the version", () => {
    const { version } = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { version: string };
    for (const code of [loader(), app()]) {
      expect(code.startsWith(`/*! es-webchat v${version} (`)).toBe(true);
      expect(code).not.toContain("es-chat v");
    }
  });

  it("stay within their size budgets (gzip)", () => {
    expect(gzipSync(loader()).length).toBeLessThan(6 * 1024);
    expect(gzipSync(app()).length).toBeLessThan(65 * 1024);
  });

  it("are minified: no comment but the banner", () => {
    for (const code of [loader(), app()]) expect(code.replace(/^\/\*!.*?\*\//, "")).not.toMatch(/(^|\n)\s*(\/\/|\/\*)/);
  });

  it("app.js names the licences of the packages in it", () => {
    expect(app().slice(0, 300)).toContain("/THIRD-PARTY-NOTICES.md");
    const notices = readFileSync(new URL("../../THIRD-PARTY-NOTICES.md", import.meta.url), "utf8");
    for (const name of ["socket.io-client", "socket.io-parser", "engine.io-client", "engine.io-parser"]) {
      expect(notices).toContain(`\`${name}\``);
    }
    expect(notices).toContain("`@socket.io/component-emitter`");
  });

  it("the loader is a classic script that asks for exactly this app.js", () => {
    expect(loader()).not.toMatch(/(^|[;}\n])\s*(import\s*[{*"'\w]|export\s)/);
    const hash = createHash("sha256").update(read("webchat/v1/app.js")).digest("hex").slice(0, 10);
    expect(loader()).toContain(hash);
  });

  it("the app exports the versioned entry that the loader calls", () => {
    expect(app()).toMatch(/export\s*\{[^}]*\bmountV1\b[^}]*\}/);
  });

  it("have paths that the WhatsApp script never takes for its own", () => {
    for (const file of WEBCHAT_FILES) expect(`https://cdn.easysocial.in/${file}`).not.toMatch(/es\.chat/);
  });

  it("the loader writes nothing in the browser: it only looks into localStorage, at one place", () => {
    expect(loader()).not.toMatch(/sessionStorage|indexedDB|document\.cookie|setItem|removeItem|\.clear\(/);
    expect(loader().match(/localStorage/g)).toHaveLength(1);
    expect(loader()).not.toMatch(/localStorage[.[]/);
  });

  // What the app writes, and that it writes nothing before the first message: tests/browser/loading.spec.ts
  it("the app keeps to localStorage", () => {
    expect(app()).not.toMatch(/sessionStorage|indexedDB|document\.cookie/);
  });

  it("make no HTML or code from text", () => {
    for (const code of [loader(), app()]) expect(code).not.toMatch(/innerHTML|\beval\(/);
  });

  it("the loader says why and throws nothing when its tag has no key", () => {
    const messages: string[] = [];
    const sandbox = {
      window: {} as Record<string, unknown>,
      document: { currentScript: null, querySelectorAll: () => [] },
      console: { info: (message: string) => messages.push(message) },
      HTMLScriptElement: class {},
    };
    runInNewContext(loader(), sandbox);
    runInNewContext(loader(), sandbox);
    // Each tag speaks for itself, and none claims the page: a later tag with a key must still start
    expect(messages).toEqual(Array(2).fill("[Web chat] Hidden: the script tag has no data-widget-key."));
    expect(Object.keys(sandbox.window)).toEqual([]);
  });
});
