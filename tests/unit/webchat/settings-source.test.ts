import { describe, expect, it, vi } from "vitest";

import availability from "../../../contract/webchat/v1/fixtures/visitor/availability.json";
import errors from "../../../contract/webchat/v1/fixtures/visitor/errors.json";
import oldApi from "../../../contract/webchat/v1/fixtures/visitor/old_api.json";
import {
  fixtureSettingsSource,
  httpSettingsSource,
  loadWithRetry,
  SettingsError,
} from "../../../src/webchat/loader/settings-source";

const reply = (status: number, body: string) => vi.fn(async () => new Response(body, { status }));
const failure = async (promise: Promise<unknown>) => (await promise.catch((error: unknown) => error)) as SettingsError;

describe("httpSettingsSource", () => {
  it("resolves to the payload, and sends no cookies", async () => {
    const fetchImpl = reply(200, JSON.stringify({ success: true, payload: { enabled: true } }));
    await expect(httpSettingsSource("https://api.test", fetchImpl).load("wc_1")).resolves.toEqual({ enabled: true });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.test/api/v1/webchat/settings",
      expect.objectContaining({
        headers: { "X-Widget-Key": "wc_1" },
        credentials: "omit",
        referrerPolicy: "strict-origin",
      }),
    );
  });

  it("tells temporary from permanent failures", async () => {
    const load = (fetchImpl: typeof fetch) => failure(httpSettingsSource("https://api.test", fetchImpl).load("k"));
    expect((await load(reply(503, "Bad gateway"))).retryable).toBe(true);
    expect((await load(vi.fn().mockRejectedValue(new TypeError("offline")))).retryable).toBe(true);
    expect((await load(reply(404, "{}"))).retryable).toBe(false);
    expect((await load(reply(200, "<html>"))).retryable).toBe(false);
  });

  it("gives up on a request after ten seconds", async () => {
    vi.useFakeTimers();
    const hanging = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    );
    const error = failure(httpSettingsSource("https://api.test", hanging).load("k"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await error).retryable).toBe(true);
    vi.useRealTimers();
  });
});

describe("loadWithRetry", () => {
  const failing = (times: number, error: Error) => {
    const load = vi.fn(async () => {
      if (load.mock.calls.length <= times) throw error;
      return { enabled: true };
    });
    return { load };
  };

  it("retries temporary failures after 1, 2, 4, 8 and 16 seconds, then rejects", async () => {
    const waits: number[] = [];
    const source = failing(99, new SettingsError("503", true));
    const options = { wait: async (ms: number) => void waits.push(ms), random: () => 0 };
    await expect(loadWithRetry(source, "k", options)).rejects.toThrow("503");
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000]);
    expect(source.load).toHaveBeenCalledTimes(6);
  });

  it("adds jitter and never comes back before the server allows it", async () => {
    const waits: number[] = [];
    const source = failing(1, new SettingsError("429", true, 5000));
    await loadWithRetry(source, "k", { wait: async (ms) => void waits.push(ms), random: () => 1 });
    const jittered = failing(1, new SettingsError("503", true));
    await loadWithRetry(jittered, "k", { wait: async (ms) => void waits.push(ms), random: () => 1 });
    expect(waits).toEqual([5000, 1250]);
  });

  it("waits as long as the server asks, but not for more than five minutes", async () => {
    const wait = vi.fn(async () => {});
    await loadWithRetry(failing(1, new SettingsError("429", true, 300_000)), "k", { wait });
    expect(wait).toHaveBeenCalledExactlyOnceWith(300_000);
    const source = failing(99, new SettingsError("429", true, 300_001));
    await expect(loadWithRetry(source, "k", { wait })).rejects.toThrow("429");
    expect(source.load).toHaveBeenCalledTimes(1);
  });

  it("does not retry a permanent failure", async () => {
    const source = failing(99, new SettingsError("403", false));
    await expect(loadWithRetry(source, "k")).rejects.toThrow("403");
    expect(source.load).toHaveBeenCalledTimes(1);
  });
});

describe("settings answers of the pinned contract", () => {
  const calls = async (answer: { status: number }) => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(answer), { status: answer.status }));
    const source = httpSettingsSource("https://api.test", fetchImpl);
    await expect(loadWithRetry(source, "k", { wait: async () => {} })).rejects.toBeInstanceOf(SettingsError);
    return fetchImpl.mock.calls.length;
  };

  it.each([
    ["old API", oldApi.route_not_deployed],
    ["INVALID_REQUEST", errors.INVALID_REQUEST],
    ["ORIGIN_NOT_ALLOWED", errors.ORIGIN_NOT_ALLOWED],
    ["CHANNEL_DISABLED", errors.CHANNEL_DISABLED],
    ["WIDGET_UPDATE_REQUIRED", errors.WIDGET_UPDATE_REQUIRED],
  ])("%s: asked once, never again", async (_, answer) => expect(await calls(answer)).toBe(1));

  it("SERVICE_UNAVAILABLE: asked again five times", async () => {
    expect(await calls(errors.SERVICE_UNAVAILABLE)).toBe(6);
  });
});

describe("fixtureSettingsSource", () => {
  it("rejects an unknown key like the API", async () => {
    const source = fixtureSettingsSource({ a: { enabled: true } });
    await expect(source.load("a")).resolves.toEqual({ enabled: true });
    expect((await failure(source.load("b"))).retryable).toBe(false);
  });
});

describe("whether the business takes new chats", () => {
  const ask = (answer: { status: number }) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(answer), { status: answer.status }));
    return { fetchImpl, isClosed: httpSettingsSource("https://api.test/", fetchImpl).isClosed!("wc_1") };
  };

  it("asks without anything about the Visitor", async () => {
    const { fetchImpl, isClosed } = ask(availability.new_visitor);
    await expect(isClosed).resolves.toBe(false);
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      "https://api.test/api/v1/webchat/availability",
      expect.objectContaining({
        headers: { "X-Widget-Key": "wc_1" },
        credentials: "omit",
        referrerPolicy: "strict-origin",
      }),
    );
  });

  it("is closed only when the API says so", async () => {
    const { new_visitor } = availability;
    const closed = { ...new_visitor, payload: { ...new_visitor.payload, can_start: false } };
    await expect(ask(closed).isClosed).resolves.toBe(true);
    for (const answer of [oldApi.route_not_deployed, errors.CHANNEL_DISABLED, { status: 200 }]) {
      await expect(ask(answer).isClosed).resolves.toBe(false);
    }
  });
});
