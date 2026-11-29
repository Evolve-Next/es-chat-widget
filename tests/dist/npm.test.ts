// Guards the npm package payload (lib/). Run after `npm run build`.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const lib = new URL("../../lib/", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  version: string;
  exports: Record<string, string | Record<string, string>>;
};

describe.runIf(existsSync(lib))("npm package payload", () => {
  it("every exports target exists", () => {
    const targets = Object.values(pkg.exports).flatMap((t) => (typeof t === "string" ? [t] : Object.values(t)));
    for (const target of targets.filter((t) => !t.includes("*") && t !== "./package.json")) {
      expect(existsSync(new URL(`../../${target}`, import.meta.url)), target).toBe(true);
    }
  });

  it("exposes mount, both config sources and the package version", async () => {
    const mod = (await import(new URL("index.js", lib).href)) as Record<string, unknown>;
    expect(typeof mod.mount).toBe("function");
    expect(typeof mod.httpConfigSource).toBe("function");
    expect(typeof mod.fixtureConfigSource).toBe("function");
    expect(mod.version).toBe(pkg.version);
  });

  it("ships the same CDN files as dist/", () => {
    for (const file of ["es.chat.js", "es.chat.min.js", "es.chat.css", "es.chat.min.css"]) {
      expect(readFileSync(new URL(`cdn/${file}`, lib), "utf8")).toBe(
        readFileSync(new URL(`../../dist/${file}`, import.meta.url), "utf8"),
      );
    }
  });
});
