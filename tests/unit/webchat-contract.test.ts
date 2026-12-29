import { describe, expect, it, vi } from "vitest";

import { isWebchatError, WebchatApi } from "../../src/webchat/api";
import type { DurableEvent, RecoverySnapshot } from "../../src/webchat/contract";
import { CONTRACT_REVISION, CONTRACT_VERSION } from "../../src/webchat/contract";
import { EventBuffer } from "../../src/webchat/recovery";
import fixtures from "../fixtures/webchat-v1.json";

describe("pinned public Visitor fixtures", () => {
  it("recognizes errors crossing the separate loader and app bundles", () => {
    expect(isWebchatError({ status: 503, code: "SERVICE_UNAVAILABLE", payload: {} })).toBe(true);
    expect(isWebchatError(new Error("arbitrary"))).toBe(false);
  });
  it("uses the shared version, settings, start and acknowledgement with secret only in the authorization header", async () => {
    expect(fixtures.version).toBe(CONTRACT_VERSION);
    expect(fixtures.revision).toBe(CONTRACT_REVISION);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(fixtures.http.settings)))
      .mockResolvedValueOnce(new Response(JSON.stringify(fixtures.http.acknowledgement), { status: 201 }));
    const api = new WebchatApi("https://fixture.invalid", "wc_fixture", fetcher);
    expect(await api.settings()).toEqual(fixtures.http.settings.payload);
    const ack = await api.json("/conversations", "POST", "<fixture-secret>", fixtures.http.start);
    expect(ack).toEqual(fixtures.http.acknowledgement.payload);
    const [url, request] = fetcher.mock.calls[1]!;
    expect(url).toBe("https://fixture.invalid/api/v1/webchat/conversations");
    const headers = new Headers(request?.headers);
    expect(headers.get("Authorization")).toBe("Bearer <fixture-secret>");
    expect(headers.get("X-Widget-Key")).toBe("wc_fixture");
    expect(request?.credentials).toBe("omit");
    expect(JSON.parse(String(request?.body))).toEqual(fixtures.http.start);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has("Authorization")).toBe(false);
  });
  it("replays the same durable HTTP and Socket.IO event only once", () => {
    const seen: DurableEvent[] = [];
    const buffer = new EventBuffer((e) => seen.push(e));
    const event = fixtures.http.events.payload.events[0]!;
    buffer.reset({ cursor: "cur_147", sequence: 147 } as RecoverySnapshot);
    const wire = fixtures.socket.wire_example;
    buffer.add({ event: wire.event, ...wire.payload });
    buffer.add(event);
    expect(seen).toHaveLength(1);
    expect(buffer.cursor).toBe("cur_148");
    expect(buffer.sequence).toBe(148);
  });
});
