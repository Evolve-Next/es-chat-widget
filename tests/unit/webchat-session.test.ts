import { describe, expect, it } from "vitest";

import type { RecoverySnapshot } from "../../src/webchat/contract";
import { IdentityStore, scopeKey } from "../../src/webchat/identity";
import { EventBuffer } from "../../src/webchat/recovery";

describe("W2 identity and replay", () => {
  it("uses the stable business scope across key rotation and isolates older key-only settings", () => {
    expect(scopeKey("scope_a", "old")).toBe(scopeKey("scope_a", "new"));
    expect(scopeKey(undefined, "old")).not.toBe(scopeKey(undefined, "new"));
    expect(scopeKey("scope_a", "old")).not.toBe(scopeKey("scope_b", "old"));
  });
  it("persists one secret at first intentional send, reuses pending message IDs, and fences reset", async () => {
    const store = new IdentityStore(window, "test_scope");
    localStorage.clear();
    expect(localStorage.length).toBe(0);
    expect(store.read().active).toBeUndefined();
    const [a, b] = await Promise.all([store.queue("one", {}), store.queue("two", {})]);
    expect(a.secret).toBe(b.secret);
    expect(a.pending.id).not.toBe(b.pending.id);
    expect(store.read().active?.pending).toHaveLength(2);
    await store.acknowledge(a.secret, a.pending.id);
    expect(store.read().active?.pending.map((x) => x.id)).toEqual([b.pending.id]);
    await store.reset();
    const c = await store.queue("new", {});
    expect(c.secret).not.toBe(a.secret);
    await store.acknowledge(a.secret, b.pending.id);
    expect(store.read().active?.secret).toBe(c.secret);
  });
  it("holds out-of-order live frames, applies contiguous events once and advances the event cursor", () => {
    const seen: number[] = [];
    const buffer = new EventBuffer((event) => seen.push(event.sequence));
    buffer.reset({ cursor: "cur_147", sequence: 147 } as RecoverySnapshot);
    const frame = (n: number) => ({
      event: "message.created",
      event_id: "evt_" + n,
      sequence: n,
      cursor: "cur_" + n,
      occurred_at: "2026-12-29T10:30:00Z",
      data: {},
    });
    buffer.add(frame(149));
    expect(seen).toEqual([]);
    expect(buffer.cursor).toBe("cur_147");
    expect(buffer.hasGap).toBe(true);
    buffer.add(frame(148));
    buffer.add(frame(149));
    expect(seen).toEqual([148, 149]);
    expect(buffer.cursor).toBe("cur_149");
    expect(buffer.hasGap).toBe(false);
  });
});

describe("W2 live session boundaries", () => {
  async function fixture() {
    const { WebchatSession } = await import("../../src/webchat/session");
    const { WebchatApi } = await import("../../src/webchat/api");
    const { default: shared } = await import("../fixtures/webchat-v1.json");
    localStorage.clear();
    const api = new WebchatApi("https://fixture.invalid", "test");
    const snapshot = (n: number) => ({
      cursor: "cur_" + n,
      sequence: n,
      unread_count: 0,
      receipts: { visitor: {}, business: {} },
      reactions: [],
      interactions: [],
    });
    const message = (n: number) => ({
      id: "msg_" + n,
      sender: "business",
      created_at: "2026-12-29T10:30:00Z",
      type: "text",
      text: { body: "Message " + n },
    });
    const socket = {
      on: () => socket,
      connect: () => socket,
      removeAllListeners: () => socket,
      disconnect: () => socket,
      emit: () => socket,
    };
    const session = new WebchatSession({
      win: window,
      api,
      settings: shared.http.settings.payload as never,
      notify: () => {},
      hideWidget: () => {},
      verify: async () => "fixture",
      socketFactory: (() => socket) as never,
    });
    const a = await session.store.queue("first", {});
    await session.store.acknowledge(a.secret, a.pending.id);
    const { vi } = await import("vitest");
    let latest = 1;
    const json = vi.spyOn(api, "json").mockImplementation(async (path, method, _secret, body) => {
      if (method === "DELETE") return {} as never;
      if (method === "POST")
        return {
          message_id: "msg_new",
          client_message_id: (body as { client_message_id: string }).client_message_id,
          accepted_at: "2026-12-29T10:31:00Z",
        } as never;
      if (path === "/conversation") return { unread_count: 0, last_message_id: "msg_" + latest } as never;
      if (path === "/availability") return { can_start: true, can_send: true } as never;
      if (path.startsWith("/messages?before"))
        return {
          messages: [message(0)],
          pagination: { before: null, has_older: false },
          snapshot: snapshot(latest),
        } as never;
      if (path === "/messages")
        return {
          messages: Array.from({ length: Math.min(latest, 30) }, (_, i) => message(Math.max(1, latest - 29) + i)),
          pagination: { before: "before", has_older: true },
          snapshot: snapshot(latest),
        } as never;
      if (path.startsWith("/events?")) {
        const start = Number(path.split("cur_")[1]);
        const end = Math.min(latest, start + 20);
        return {
          events: Array.from({ length: end - start }, (_, i) => ({
            event: "message.created",
            event_id: "evt_" + (start + i + 1),
            sequence: start + i + 1,
            cursor: "cur_" + (start + i + 1),
            occurred_at: "2026-12-29T10:30:00Z",
            data: message(start + i + 1),
          })),
          pagination: { after: "cur_" + end, has_more: end < latest },
        } as never;
      }
      return {} as never;
    });
    return {
      session,
      json,
      vi,
      a,
      setLatest: (n: number) => {
        latest = n;
      },
    };
  }
  it("recovers every missed event from its held cursor on reopening, and orders same-timestamp older rows first", async () => {
    const { session, vi, setLatest, json } = await fixture();
    try {
      session.show();
      await vi.waitFor(() => expect(session.view.messages).toHaveLength(1));
      await vi.waitFor(() => expect(session.view.availability?.can_send).toBe(true));
      session.hide();
      setLatest(37);
      session.show();
      await vi.waitFor(() => expect(session.view.messages).toHaveLength(37));
      expect(json.mock.calls.some(([p]) => p === "/events?after=cur_1")).toBe(true);
      await session.older();
      expect(session.view.messages[0]?.id).toBe("msg_0");
    } finally {
      session.destroy();
    }
  });
  it("ignores a late revoked response for a reset identity without clearing the new identity", async () => {
    const { session, json, vi, a } = await fixture();
    const { WebchatError } = await import("../../src/webchat/api");
    let rejectOld: (e: unknown) => void = () => {};
    json.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = reject;
        }),
    );
    try {
      session.show();
      await vi.waitFor(() =>
        expect(json.mock.calls.some(([p, , s]) => p === "/conversation" && s === a.secret)).toBe(true),
      );
      await session.reset();
      await session.send("new identity");
      const fresh = session.authorizedSecret;
      expect(fresh).not.toBe(a.secret);
      rejectOld(new WebchatError(410, "CONVERSATION_REVOKED"));
      await new Promise((r) => setTimeout(r, 30));
      expect(session.authorizedSecret).toBe(fresh);
      expect(session.view.messages.some((m) => m.id === "msg_new")).toBe(true);
    } finally {
      session.destroy();
    }
  });
  it("does not retry a terminal conflict or send after the server requires an update", async () => {
    const { session, json, vi } = await fixture();
    const { WebchatError } = await import("../../src/webchat/api");
    try {
      json.mockRejectedValueOnce(new WebchatError(409, "MESSAGE_ID_CONFLICT"));
      await session.send("conflict");
      const conflict = session.view.pending.find((p) => p.text === "conflict")!;
      expect(conflict.terminal).toBe(true);
      const count = json.mock.calls.length;
      await session.retry(conflict.id);
      expect(json.mock.calls.length).toBe(count);
      json.mockRejectedValueOnce(new WebchatError(426, "WIDGET_UPDATE_REQUIRED"));
      await session.send("outdated");
      expect(session.view.updateRequired).toBe(true);
      await session.send("do not transmit");
      expect(session.view.pending.some((p) => p.text === "do not transmit")).toBe(false);
      await vi.waitFor(() => expect(session.view.status).toMatch(/refresh this page/i));
    } finally {
      session.destroy();
    }
  });
  it("stops new submissions and reopening after an upgrade response from conversation refresh", async () => {
    const { session, json, vi } = await fixture();
    const { WebchatError } = await import("../../src/webchat/api");
    try {
      json.mockRejectedValueOnce(new WebchatError(426, "WIDGET_UPDATE_REQUIRED"));
      session.show();
      await vi.waitFor(() => expect(session.view.updateRequired).toBe(true));
      const calls = json.mock.calls.length;
      await session.send("never sent");
      session.hide();
      session.show();
      await session.refreshAvailability();
      await new Promise((r) => setTimeout(r, 20));
      expect(json.mock.calls.length).toBe(calls);
    } finally {
      session.destroy();
    }
  });
  it("latches upgrade-required errors at the API boundary so subsequent requests never reach the network", async () => {
    const { WebchatApi } = await import("../../src/webchat/api");
    const { vi } = await import("vitest");
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ success: false, payload: { code: "WIDGET_UPDATE_REQUIRED" } }), { status: 426 }),
      );
    const api = new WebchatApi("https://fixture.invalid", "widget", transport);
    const listener = vi.fn();
    api.onUpdateRequired(listener);
    await expect(api.json("/availability")).rejects.toMatchObject({ code: "WIDGET_UPDATE_REQUIRED" });
    expect(listener).toHaveBeenCalledTimes(1);
    await expect(api.json("/messages", "POST", "fixture", {})).rejects.toMatchObject({
      code: "WIDGET_UPDATE_REQUIRED",
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
