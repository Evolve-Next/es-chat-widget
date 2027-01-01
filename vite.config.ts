import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

import { fixtures } from "./src/dev/fixtures.ts";
import { answerSettings, wireFixtures } from "./src/webchat/contract/fixtures.ts";
import type { FakeApi } from "./tests/webchat/fake-api.ts";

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

/** Dev-only stand-in for the Web chat API, without its socket. Fixture names are the widget keys (webchat.html). */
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
    /** The API in memory that the tests use. It answers every message, so that there is something to look at. */
    let api: Promise<FakeApi> | undefined;
    const answered = new Set<string>();
    server.middlewares.use("/api/v1/webchat", async (req, res) => {
      const { method = "GET", headers } = req;
      let answer: { status: number; body?: unknown };
      if (req.url === "/settings") {
        const body = answerSettings(String(headers["x-widget-key"]));
        answer = { status: body.status, body };
      } else {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const text = Buffer.concat(chunks).toString();
        api ??= import("./tests/webchat/fake-api.ts").then(
          ({ FakeApi }) => new FakeApi({ now: Date.now, keys: Object.keys(wireFixtures), origins: ["dev"] }),
        );
        const fake = await api;
        const names = ["authorization", "x-widget-key", "content-type"].filter((name) => headers[name]);
        answer = fake.handle({
          method,
          path: req.originalUrl ?? "",
          headers: Object.fromEntries(names.map((name) => [name, String(headers[name])])),
          origin: "dev",
          ...(text ? { body: JSON.parse(text) as unknown } : {}),
        });
        const withPerson = new URL(String(headers.referer ?? "http://local")).searchParams.get("person") === "1";
        for (const lead of fake.leads) {
          const last = lead.messages.at(-1);
          if (last?.sender !== "visitor" || answered.has(last.id)) continue;
          answered.add(last.id);
          const reply = {
            type: "text",
            text: { body: "Thanks! This is the dev server, so nobody else reads this." },
            ...(withPerson && { sender_name: "Maya" }),
          };
          setTimeout(() => fake.say(lead, reply), 3000);
        }
        for (const violation of fake.violations.splice(0)) server.config.logger.error(violation);
      }
      res.setHeader("Content-Type", "application/json");
      res.statusCode = answer.status;
      res.end(JSON.stringify(answer.body));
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
