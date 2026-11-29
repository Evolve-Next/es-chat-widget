// Guards the public CDN contract. Run after `npm run build` (npm run test:dist does both).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const dist = new URL("../../dist/", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, dist), "utf8");
const PUBLIC_FILES = ["es.chat.css", "es.chat.js", "es.chat.min.css", "es.chat.min.js"];

describe.runIf(existsSync(dist))("dist contract", () => {
  it("contains exactly the four public files and no source maps", () => {
    expect(readdirSync(dist).sort()).toEqual(PUBLIC_FILES);
    for (const file of PUBLIC_FILES) expect(read(file)).not.toMatch(/sourceMappingURL/);
  });

  it("minified files are smaller than their readable twins", () => {
    expect(statSync(new URL("es.chat.min.js", dist)).size).toBeLessThan(statSync(new URL("es.chat.js", dist)).size);
    expect(statSync(new URL("es.chat.min.css", dist)).size).toBeLessThan(statSync(new URL("es.chat.css", dist)).size);
  });

  it("keeps the minified script within the size budget (live v0 was 10.9 KB)", () => {
    expect(statSync(new URL("es.chat.min.js", dist)).size).toBeLessThan(10 * 1024);
  });

  it("scripts are classic (no import/export) and carry the version banner", () => {
    for (const file of ["es.chat.js", "es.chat.min.js"]) {
      const code = read(file);
      expect(code).toMatch(/^\/\*! es-chat v\d+\.\d+\.\d+/);
      expect(code).not.toMatch(/^\s*(import|export)\s/m);
    }
  });

  it("stylesheets keep the selectors customer sites may override", () => {
    for (const file of ["es.chat.css", "es.chat.min.css"]) {
      const css = read(file);
      for (const selector of [".es-chat-container", ".es-chat-iconButton", ".es-chat-box", ".es-start-button", ".es-powered-by"]) {
        expect(css).toContain(selector);
      }
    }
  });

  it("evaluates without throwing and logs the missing-token error when no token is given", () => {
    const errors: unknown[] = [];
    const sandbox = {
      window: {} as Record<string, unknown>,
      document: { currentScript: null, querySelector: () => null },
      console: { error: (m: unknown) => errors.push(m), info: () => {} },
      HTMLScriptElement: class {},
    };
    runInNewContext(read("es.chat.min.js"), sandbox);
    expect(errors).toEqual(["A valid token is required"]);
    expect((sandbox.window.ESChat as { version: string }).version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
