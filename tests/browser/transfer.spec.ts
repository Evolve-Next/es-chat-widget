/**
 * Review of W3: media.spec.ts fails in WebKit at the body of the PUT and at a picture from a blob: address. Here a real
 * HTTP server answers and nothing is intercepted, and once the same with interception: is it the product or the test?
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Rolldown } from "vite";
import { build } from "vite";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);
const GIF = Buffer.from("R0lGODlhAQABAIAAAP8AAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");

for (const mode of ["real", "continue", "fulfill"] as const) {
  for (const [kind, picture] of [
    ["png", PNG],
    ["gif", GIF],
  ] as const) {
    test(`transfer and ${kind} over ${mode}`, async ({ page }) => {
      const entry = fileURLToPath(new URL("transfer.page.ts", import.meta.url));
      const result = await build({
        configFile: false,
        logLevel: "error",
        publicDir: false,
        build: { write: false, lib: { entry, formats: ["es"], fileName: "review" } },
      });
      const script = ([result].flat() as Rolldown.RolldownOutput[])[0]!.output[0].code;
      let received = -1;
      let sentType: string | undefined;
      const server = createServer((request, response) => {
        if (request.url === "/script.js") return response.setHeader("content-type", "text/javascript").end(script);
        if (request.url === "/storage") {
          let bytes = 0;
          sentType = request.headers["content-type"];
          request.on("data", (part: Buffer) => (bytes += part.length));
          return request.on("end", () => {
            received = bytes;
            response.end();
          });
        }
        if (request.url?.includes("/files/")) return response.setHeader("content-type", `image/${kind}`).end(picture);
        response.setHeader("content-type", "text/html").end('<script type="module" src="/script.js"></script>');
      });
      await new Promise<void>((resolve) => server.listen(5533, "127.0.0.1", resolve));
      try {
        if (mode === "continue") await page.route("**/*", (route) => route.continue());
        if (mode === "fulfill") {
          // As media.spec.ts does it
          await page.route(/\/(storage|files\/.*)$/, (route) => {
            const request = route.request();
            if (!request.url().endsWith("/storage"))
              return route.fulfill({ headers: { "content-type": `image/${kind}` }, body: picture });
            received = request.postDataBuffer()?.length ?? 0;
            sentType = request.headers()["content-type"];
            return route.fulfill({ status: 200 });
          });
        }
        await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
        await page.waitForFunction(() => "review" in window);
        const seen = await page.evaluate(() => (window as unknown as { review(): Promise<object> }).review());
        console.info(JSON.stringify({ mode, kind, received, sentType, ...seen }));
        expect({ received, sentType, ...seen }).toMatchObject({
          received: 3_000_000,
          sentType: "application/pdf",
          status: 200,
          width: 1,
          copied: 1,
        });
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  }
}
