import { describe, expect, it, vi } from "vitest";

import { fixtureConfigSource, httpConfigSource, WidgetConfigError } from "../../src/core/config";
import { fixtures } from "../../src/dev/fixtures";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("httpConfigSource", () => {
  it("requests the public data endpoint for the token and returns the payload", async () => {
    const fetchImpl = vi.fn(async () => json({ success: true, payload: fixtures.default }));
    const config = await httpConfigSource("https://api.example.test/", fetchImpl).load("a b");

    expect(fetchImpl).toHaveBeenCalledWith("https://api.example.test/api/v1/whatsapp-widget/data?token=a%20b", {
      method: "GET",
      credentials: "omit",
    });
    expect(config).toEqual(fixtures.default);
  });

  it("rejects with the API message on an invalid token", async () => {
    const fetchImpl = vi.fn(async () => json({ success: false, message: "Token not valid" }, 401));
    await expect(httpConfigSource("https://x", fetchImpl).load("t")).rejects.toThrow(
      new WidgetConfigError("Token not valid"),
    );
  });

  it("rejects on non-JSON and network failures", async () => {
    await expect(
      httpConfigSource(
        "https://x",
        vi.fn(async () => new Response("<html>", { status: 502 })),
      ).load("t"),
    ).rejects.toThrow("Widget config request failed (502)");
    await expect(
      httpConfigSource(
        "https://x",
        vi.fn(async () => {
          throw new TypeError("Failed to fetch");
        }),
      ).load("t"),
    ).rejects.toThrow(/Network error/);
  });
});

describe("fixtureConfigSource", () => {
  it("returns a copy per load and rejects unknown tokens", async () => {
    const source = fixtureConfigSource(fixtures);
    const a = await source.load("default");
    a.businessName = "changed";

    expect((await source.load("default")).businessName).toBe("EasySocial");
    await expect(source.load("nope")).rejects.toBeInstanceOf(WidgetConfigError);
  });
});
