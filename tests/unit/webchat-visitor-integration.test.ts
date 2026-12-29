import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "socket.io";
import { describe, expect, it, vi } from "vitest";

import { WebchatApi } from "../../src/webchat/api";
import type { RecoverySnapshot, Settings } from "../../src/webchat/contract";
import { pageContext } from "../../src/webchat/identity";
import { renderPublicMessage } from "../../src/webchat/messages";
import { WebchatSession } from "../../src/webchat/session";
import shared from "../fixtures/webchat-v1.json";

const positions = () => ({
  delivered: { through_message_id: null, at: null },
  read: { through_message_id: null, at: null },
});
const availability = {
  available: true,
  can_start: true,
  can_send: true,
  can_upload: true,
  can_react: true,
  can_submit_csat: true,
  retry_after: null,
};
const message = {
  id: "msg_1",
  sender: "business",
  type: "text",
  created_at: "2026-12-29T10:30:00Z",
  text: { body: "Hello" },
};
const prompt = shared.public_messages.find((m) => m.id === "msg_9bb2")!;
const csat = shared.public_messages.find((m) => m.id === "msg_ab02")!;

describe("Visitor integration repair", () => {
  it("bounds optional context by Unicode code points, strips sensitive URL parts, and omits oversized URLs", () => {
    const context = pageContext({
      location: { href: "https://fixture.test/" + "x".repeat(2050) + "?utm_source=sample#private" },
      document: { title: "😀".repeat(300), referrer: "https://referrer.test/private/path?secret=yes#private" },
      navigator: { language: "a".repeat(100) },
      matchMedia: () => ({ matches: false }),
    } as unknown as Window);
    expect(context.page_url).toBeUndefined();
    expect(Array.from(context.page_title!).length).toBe(256);
    expect(context.language).toHaveLength(64);
    expect(context.referrer).toBe("https://referrer.test");
    expect(context.utm?.source).toBe("sample");
  });

  it("preserves free CSAT and reactions while paid choices are unavailable, then disables all blocked actions", () => {
    const api = new WebchatApi("https://fixture.invalid", "fixture");
    const send = vi.fn();
    const opts = { api, secret: () => "fixture", send, react: true, canChoose: false, canSubmitCsat: true };
    const paid = renderPublicMessage(document, prompt as never, opts);
    const free = renderPublicMessage(document, csat as never, opts);
    expect([...paid.node.querySelectorAll<HTMLButtonElement>(".wc-choice")].every((b) => b.disabled)).toBe(true);
    const excellent = [...free.node.querySelectorAll<HTMLButtonElement>(".wc-choice")].find(
      (b) => b.textContent === "Excellent",
    )!;
    expect(excellent.disabled).toBe(false);
    excellent.click();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "interactive", interactive: expect.objectContaining({ type: "csat_reply" }) }),
    );
    const blocked = renderPublicMessage(document, csat as never, { ...opts, react: false, canSubmitCsat: false });
    expect([...blocked.node.querySelectorAll<HTMLButtonElement>(".wc-choice")].every((b) => b.disabled)).toBe(true);
    expect(blocked.node.querySelector("details")).toBeNull();
    paid.destroy();
    free.destroy();
    blocked.destroy();
  });

  it("recovers actual Socket.IO middleware denial and server disconnect, replaying the exact dropped receipt", async () => {
    localStorage.clear();
    const http = createServer();
    const server = new Server(http, { cors: { origin: "*" } });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address() as AddressInfo;
    const ns = server.of("/webchat");
    let attempts = 0;
    let lost = false;
    const receipts: string[] = [];
    ns.use((_socket, next) => {
      if (++attempts === 1) next(Object.assign(new Error("Temporary"), { data: { code: "SERVICE_UNAVAILABLE" } }));
      else next();
    });
    ns.on("connection", (socket) => {
      socket.on("message.read", ({ data }) => {
        if (!lost) {
          lost = true;
          // Drop the receipt before persistence, exactly like a server queue/connection failure.
          socket.disconnect(false);
        } else receipts.push(data.through_message_id);
      });
      socket.emit("conversation.ready", { data: { cursor: "cur_1", sequence: 1 } });
    });
    const snapshot = () =>
      ({
        cursor: "cur_1",
        sequence: 1,
        unread_count: 1,
        receipts: { visitor: positions(), business: positions() },
        reactions: [],
        interactions: [],
      }) satisfies RecoverySnapshot;
    const api = new WebchatApi("http://127.0.0.1:" + address.port, "fixture");
    const json = vi.spyOn(api, "json").mockImplementation(async (path) => {
      if (path === "/conversation")
        return { unread_count: 1, last_message_id: message.id, snapshot: snapshot() } as never;
      if (path === "/messages")
        return { messages: [message], pagination: { before: null, has_older: false }, snapshot: snapshot() } as never;
      if (path === "/availability") return availability as never;
      if (path.startsWith("/events")) return { events: [], pagination: { has_more: false } } as never;
      return {} as never;
    });
    const session = new WebchatSession({
      win: window,
      api,
      settings: shared.http.settings.payload as Settings,
      notify: () => {},
      hideWidget: () => {},
      verify: async () => "fixture",
    });
    try {
      const a = await session.store.queue("first", {});
      await session.store.acknowledge(a.secret, a.pending.id);
      session.show();
      await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(2), { timeout: 12000 });
      await vi.waitFor(() => expect(session.view.messages[0]?.id).toBe(message.id));
      session.receipt("message.read", message.id);
      await vi.waitFor(() => expect(lost).toBe(true), { timeout: 3000 });
      await vi.waitFor(() => expect(receipts).toEqual([message.id]), { timeout: 12000 });
      expect(attempts).toBeGreaterThanOrEqual(3);
      expect(session.authorizedSecret).toBe(a.secret);
      expect(json.mock.calls.filter(([p]) => p === "/conversation").length).toBeGreaterThanOrEqual(3);
    } finally {
      session.destroy();
      await server.close();
    }
  }, 30000);

  it("reconciles obsolete aliases via same-sequence snapshot without skipping durable messages", async () => {
    localStorage.clear();
    const api = new WebchatApi("https://fixture.invalid", "fixture");
    const baseState = prompt.interaction!;
    const alias = { ...prompt, id: "msg_alias" };
    let seq = 1;
    let obsolete = false;
    const snapshot = (): RecoverySnapshot =>
      ({
        cursor: "cur_" + seq,
        sequence: seq,
        unread_count: 0,
        receipts: { visitor: positions(), business: positions() },
        reactions: [],
        interactions: [prompt, alias].map((m) => ({
          message_id: m.id,
          interaction: { ...baseState, state: obsolete ? "obsolete" : "pending" },
        })),
      }) as RecoverySnapshot;
    const json = vi.spyOn(api, "json").mockImplementation(async (path) => {
      if (path === "/conversation")
        return { unread_count: 0, last_message_id: prompt.id, snapshot: snapshot() } as never;
      if (path === "/messages")
        return {
          messages: [prompt, alias],
          pagination: { before: null, has_older: false },
          snapshot: snapshot(),
        } as never;
      if (path === "/availability") return availability as never;
      if (path.startsWith("/events"))
        return {
          events:
            seq === 2 && path.endsWith("cur_1")
              ? [
                  {
                    event: "message.created",
                    event_id: "evt_2",
                    cursor: "cur_2",
                    sequence: 2,
                    occurred_at: message.created_at,
                    data: message,
                  },
                ]
              : [],
          pagination: { has_more: false },
        } as never;
      return {} as never;
    });
    const handlers = new Map<string, (...args: never[]) => void>();
    const socket = {
      on: (event: string, fn: (...args: never[]) => void) => {
        handlers.set(event, fn);
        return socket;
      },
      connect: () => socket,
      removeAllListeners: () => socket,
      disconnect: () => socket,
      emit: () => socket,
      active: true,
    };
    const session = new WebchatSession({
      win: window,
      api,
      settings: shared.http.settings.payload as Settings,
      notify: () => {},
      hideWidget: () => {},
      verify: async () => "fixture",
      socketFactory: (() => socket) as never,
    });
    try {
      const a = await session.store.queue("first", {});
      await session.store.acknowledge(a.secret, a.pending.id);
      session.show();
      await vi.waitFor(() => expect(handlers.has("conversation.ready")).toBe(true));
      expect(session.view.snapshot?.interactions.every((x) => x.interaction.state === "pending")).toBe(true);
      obsolete = true;
      handlers.get("conversation.ready")?.();
      await vi.waitFor(() =>
        expect(session.view.snapshot?.interactions.every((x) => x.interaction.state === "obsolete")).toBe(true),
      );
      seq = 2;
      handlers.get("conversation.ready")?.();
      await vi.waitFor(() => expect(session.view.messages.some((m) => m.id === message.id)).toBe(true));
      expect(json.mock.calls.some(([path]) => path === "/events?after=cur_1")).toBe(true);
    } finally {
      session.destroy();
    }
  });
});
