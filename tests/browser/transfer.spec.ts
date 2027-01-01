/**
 * The transfer, a downloaded picture and the cancellation of a page that goes away, with a real server on another origin
 * and nothing intercepted: Playwright WebKit does not show the body of an intercepted PUT.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Rolldown } from "vite";
import { build } from "vite";

const PICTURES = {
  png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  gif: "R0lGODlhAQABAIAAAP8AAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==",
};
/** Browsers can run at the same time, each with its own server. */
const PORTS: Record<string, number> = { chromium: 5532, webkit: 5533, firefox: 5534 };

let script: string;
test.beforeAll(async () => {
  const result = await build({
    configFile: false,
    logLevel: "error",
    publicDir: false,
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL("transfer.page.ts", import.meta.url)),
        formats: ["es"],
        fileName: "transfer",
      },
    },
  });
  script = ([result].flat() as Rolldown.RolldownOutput[])[0]!.output[0].code;
});

/** @param answer for what is not the page itself, after the browser was given permission */
const serve = async (port: number, answer: (request: IncomingMessage, response: ServerResponse) => void) => {
  const server = createServer((request, response) => {
    if (request.url === "/") {
      return response.setHeader("content-type", "text/html").end('<script type="module" src="/script.js"></script>');
    }
    if (request.url === "/script.js") return response.setHeader("content-type", "text/javascript").end(script);
    if (request.url === "/next") return response.setHeader("content-type", "text/html").end("Next page");
    // Firefox asks by itself
    if (request.url === "/favicon.ico") return response.writeHead(404).end();
    response.setHeader("access-control-allow-origin", `http://127.0.0.1:${port}`);
    if (request.method !== "OPTIONS") return answer(request, response);
    response.setHeader("access-control-allow-headers", "Authorization, X-Widget-Key, Content-Type");
    response.setHeader("access-control-allow-methods", "GET, PUT, DELETE");
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
};

test.describe.configure({ mode: "serial" });

for (const [kind, picture] of Object.entries(PICTURES)) {
  test(`a whole file arrives with the type of the grant, and a ${kind} shows from its bytes`, async ({
    page,
    browserName,
  }) => {
    const port = PORTS[browserName]!;
    let received = -1;
    let headers: IncomingMessage["headers"] = {};
    const close = await serve(port, (request, response) => {
      if (request.url !== "/storage") {
        return response.setHeader("content-type", `image/${kind}`).end(Buffer.from(picture, "base64"));
      }
      let bytes = 0;
      headers = request.headers;
      request.on("data", (part: Buffer) => (bytes += part.length));
      request.on("end", () => {
        received = bytes;
        response.end();
      });
    });
    try {
      await page.goto(`http://127.0.0.1:${port}/`);
      await page.waitForFunction(() => "review" in window);
      const seen = await page.evaluate(() => window.review.transfer());
      expect(seen).toMatchObject({ status: 200, sent: 3_000_000, type: `image/${kind}`, width: 1, copied: 1 });
      expect(received).toBe(3_000_000);
      expect(headers["content-type"]).toBe("application/pdf");
      for (const name of ["authorization", "x-widget-key", "cookie"]) expect(headers).not.toHaveProperty(name);
    } finally {
      await close();
    }
  });
}

test("a page that goes away still cancels its upload", async ({ page, browserName }) => {
  const port = PORTS[browserName]!;
  const seen: string[] = [];
  const close = await serve(port, (request, response) => {
    seen.push(`${request.method} ${request.url} ${request.headers.authorization?.slice(0, 8)}`);
    response.setHeader("content-type", "application/json").end("{}");
  });
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => "review" in window);
    await page.evaluate(() => window.review.cancelOnLeave());
    await page.goto(`http://127.0.0.1:${port}/next`);
    await expect.poll(() => seen).toEqual(["DELETE /api/v1/webchat/uploads/upload_1 Bearer s"]);
  } finally {
    await close();
  }
});
