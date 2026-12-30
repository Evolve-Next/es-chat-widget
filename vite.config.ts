import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

import { fixtures } from "./src/dev/fixtures.ts";
import { wireFixtures } from "./src/webchat/contract/fixtures.ts";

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

/** Dev-only stand-in for Web chat's `GET /api/v1/webchat/settings`. Fixture names are the widget keys (webchat.html). */
const mockWebchatApi = (): Plugin => ({
  name: "es-chat:mock-webchat-api",
  configureServer(server) {
    // Untouched, as the CDN serves them: Vite would rewrite the loader's import() and break the classic script
    server.middlewares.use("/dist-webchat/webchat/v1/", (req, res, next) => {
      const file = /^\/(chat|app)\.js(\?|$)/.exec(req.url ?? "")?.[1];
      if (!file) return next();
      try {
        const code = readFileSync(new URL(`./dist-webchat/webchat/v1/${file}.js`, import.meta.url));
        res.setHeader("Content-Type", "text/javascript");
        res.end(code);
      } catch {
        next();
      }
    });
    server.middlewares.use("/api/v1/webchat/settings", (req, res) => {
      const payload = (wireFixtures as Record<string, unknown>)[String(req.headers["x-widget-key"])];
      res.setHeader("Content-Type", "application/json");
      res.statusCode = payload ? 200 : 404;
      res.end(JSON.stringify({ status: res.statusCode, success: Boolean(payload), message: "", payload }));
    });
  },
});

/**
 * Shared config for the dev server, Storybook and Vitest.
 * Production bundles are produced by scripts/build.mjs, which layers the CDN output settings on top of this file.
 */
export default defineConfig({
  plugins: [mockWidgetApi(), mockWebchatApi()],
  define: {
    __ES_CHAT_VERSION__: JSON.stringify(pkg.version),
    __WEBCHAT_APP_VERSION__: JSON.stringify("dev"),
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
    ],
  },
});
