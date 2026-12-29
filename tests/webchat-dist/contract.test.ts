import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../dist-webchat/webchat/v1/", import.meta.url);
describe.runIf(existsSync(root))("Web chat CDN v1", () => {
  it("ships only the separate versioned lazy loader and app without maps", () => {
    expect(readdirSync(root).sort()).toEqual(["chat-app.js", "chat.js"]);
    expect(readFileSync(new URL("chat.js", root), "utf8")).toContain("chat-app.js");
    for (const file of ["chat.js", "chat-app.js"])
      expect(readFileSync(new URL(file, root), "utf8")).not.toMatch(/sourceMappingURL/);
  });
});
