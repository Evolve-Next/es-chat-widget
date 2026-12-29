import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

import { fixtures } from "./src/dev/fixtures.ts";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

/**
 * Dev-only stand-in for `GET /api/v1/whatsapp-widget/data?token=`. Fixture names are the tokens, so the built
 * bundle can be exercised end to end (embed.html) without a real widget token.
 */
const mockWidgetApi = (): Plugin => ({
  name: "es-chat:mock-widget-api",
  configureServer(server) {
    server.middlewares.use("/api/v1/whatsapp-widget/data", (req, res) => {
      const token = new URL(req.url ?? "", "http://local").searchParams.get("token") ?? "";
      const payload = (fixtures as Record<string, unknown>)[token];
      res.setHeader("Content-Type", "application/json");
      res.statusCode = payload ? 200 : 401;
      res.end(
        JSON.stringify(
          payload
            ? { status: 200, success: true, message: "success", payload }
            : { status: 401, success: false, message: "Token not valid" },
        ),
      );
    });
  },
});

/**
 * Shared config for the dev server, Storybook and Vitest.
 * Production bundles are produced by scripts/build.mjs, which layers the CDN output settings on top of this file.
 */
export default defineConfig({
  plugins: [mockWidgetApi()],
  define: {
    __ES_CHAT_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    target: "es2018",
    sourcemap: false,
  },
  server: {
    port: 5180,
    strictPort: true,
  },
  preview: {
    port: 4174,
    strictPort: true,
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "happy-dom",
          include: ["tests/unit/**/*.test.ts"],
          // The widget adds <link>/<script> tags; happy-dom should treat them as loaded, not fetch them.
          environmentOptions: { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: true } } },
        },
      },
      {
        extends: true,
        test: { name: "dist", environment: "node", include: ["tests/dist/**/*.test.ts"] },
      },
      {
        extends: true,
        test: { name: "webchat-dist", environment: "node", include: ["tests/webchat-dist/**/*.test.ts"] },
      },
    ],
  },
});
