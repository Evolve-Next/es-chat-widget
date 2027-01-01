/**
 * Built app.js against a REAL cross-origin Socket.IO server (127.0.0.1, free ports).
 * Proves WebSocket, fetch-based long-polling (with WebSockets blocked), multi-packet polling answers,
 * 100 KB + emoji frames in both directions, reconnect & fallback-to-polling-then-WebSocket on next connection,
 * server refusal & revocation, and zero lingering open requests after closing during long-polling.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Socket } from "socket.io";
import { Server } from "socket.io";

import { wireFixtures } from "../../src/webchat/contract/fixtures.ts";
import { examples, FakeApi, problem } from "../webchat/fake-api.ts";
import { chat } from "./harness.ts";

const BUILT_LOADER = readFileSync(new URL("../../hosting/webchat/v1/chat.js", import.meta.url));
const BUILT_APP = readFileSync(new URL("../../hosting/webchat/v1/app.js", import.meta.url));
const WIDGET_KEY = "wc_live_test";

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

const listen = (server: ReturnType<typeof createServer>): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });

const closeServer = (server: ReturnType<typeof createServer>): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

const ALLOWED_HEADERS = ["authorization", "x-widget-key", "content-type"];

// Its real waits, such as the one before a new connection, can add up to more than half a minute on a busy machine
test.beforeEach(() => test.slow());

const startLiveRig = async () => {
  const origins: string[] = [];
  const api = new FakeApi({ now: Date.now, keys: [WIDGET_KEY], origins });
  const auths: unknown[] = [];
  const transports: string[] = [];
  const received: [string, unknown][] = [];
  const openSocketRequests = new Set<IncomingMessage>();
  /** What every request to the API says about the page. */
  const referrers = new Set<string | undefined>();
  let lastSocket: Socket | null = null;
  let refuseCode: string | null = null;
  let slowHandshakeMs = 0;
  let pageOrigin = "";

  const apiServer = createServer();
  const io = new Server(apiServer, {
    path: "/socket.io",
    cors: { origin: "*" },
    maxHttpBufferSize: 2 * 1024 * 1024,
  });

  // Intercept requests so REST API requests go to FakeApi and /socket.io requests are counted and optionally delayed
  const engineListeners = apiServer.listeners("request").slice() as ((
    req: IncomingMessage,
    res: ServerResponse,
  ) => void)[];
  apiServer.removeAllListeners("request");

  apiServer.on("request", (req, res) => {
    const url = req.url ?? "/";
    if (!req.headers.upgrade) referrers.add(req.headers.referer);
    if (url.startsWith("/socket.io")) {
      openSocketRequests.add(req);
      res.on("close", () => openSocketRequests.delete(req));
      const forward = () => {
        if (res.destroyed) return;
        for (const listener of engineListeners) listener.call(apiServer, req, res);
      };
      if (slowHandshakeMs > 0) setTimeout(forward, slowHandshakeMs);
      else forward();
      return;
    }

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader(
      "Access-Control-Allow-Headers",
      String(
        req.headers["access-control-request-headers"] ?? "Content-Type, Authorization, X-Widget-Key, X-Widget-Version",
      ),
    );
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url === "/api/v1/webchat/settings") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, payload: wireFixtures.default }));
      return;
    }
    void readBody(req).then((raw) => {
      const headers = Object.fromEntries(
        ALLOWED_HEADERS.flatMap((name) => (typeof req.headers[name] === "string" ? [[name, req.headers[name]]] : [])),
      );
      const answer = api.handle({
        method: (req.method ?? "GET") as "GET" | "POST",
        path: url,
        origin: String(req.headers.origin ?? pageOrigin),
        headers,
        ...(raw ? { body: JSON.parse(raw) as unknown } : {}),
      });
      res.writeHead(answer.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
  });

  const namespace = io.of("/webchat");
  namespace.use((socket, next) => {
    auths.push(socket.handshake.auth);
    if (!refuseCode) return next();
    const { message, data } = examples<{ message: string; data: unknown }>("socket.connect_errors")[refuseCode]!;
    next(Object.assign(new Error(message), { data }));
  });
  namespace.on("connection", (socket) => {
    lastSocket = socket;
    transports.push(socket.conn.transport.name);
    socket.onAny((name: string, frame: unknown) => received.push([name, frame]));
    const lead = api.leads.at(-1);
    if (lead) {
      socket.emit("conversation.ready", {
        event: "conversation.ready",
        data: { cursor: `seq_${lead.events.length}`, sequence: lead.events.length },
      });
    }
  });

  const apiPort = await listen(apiServer);
  const apiOrigin = `http://127.0.0.1:${apiPort}`;

  const pageServer = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/webchat/v1/chat.js") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      res.end(BUILT_LOADER);
      return;
    }
    if (path === "/webchat/v1/app.js") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      res.end(BUILT_APP);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><meta name="referrer" content="unsafe-url"><title>Cross-origin shop</title><main><h1>Lamp shop</h1></main><script src="/webchat/v1/chat.js" data-widget-key="${WIDGET_KEY}" data-api="${apiOrigin}" async></script>`,
    );
  });
  const pagePort = await listen(pageServer);
  pageOrigin = `http://127.0.0.1:${pagePort}`;
  origins.push(pageOrigin);

  /** Emits a contract-shaped message.created event directly over the real Socket.IO socket. */
  const pushMessage = (body: string, customId?: string) => {
    const lead = api.lead;
    const id = customId ?? `msg_live_${lead.events.length + 1}`;
    const createdAt = new Date().toISOString();
    const message = {
      id,
      sender: "business" as const,
      created_at: createdAt,
      type: "text" as const,
      text: { body },
    };
    if (!customId) lead.messages.push(message);
    const frame = {
      event: "message.created",
      event_id: `evt_live_${lead.events.length + 1}`,
      sequence: lead.events.length + 1,
      occurred_at: createdAt,
      data: message,
    };
    if (!customId) lead.events.push(frame);
    lastSocket!.emit("message.created", frame);
    return frame;
  };

  return {
    api,
    io,
    namespace,
    apiOrigin,
    pageOrigin,
    auths,
    transports,
    received,
    openSocketRequests,
    referrers,
    get lastSocket() {
      return lastSocket;
    },
    setRefuse(code: string | null) {
      refuseCode = code;
    },
    setSlowHandshake(ms: number) {
      slowHandshakeMs = ms;
    },
    pushMessage,
    async stop() {
      // A connection that the browser keeps for later would hold the end up
      setTimeout(() => [apiServer, pageServer].forEach((server) => server.closeAllConnections()), 1000);
      await io.close();
      await Promise.all([closeServer(apiServer), closeServer(pageServer)]);
    },
  };
};

/** Blocks the first `count` WebSocket attempts in the page so Socket.IO falls back to fetch-based long-polling. */
const blockWebSockets = (page: Page, count: number) =>
  page.addInitScript((limit) => {
    const RealWebSocket = window.WebSocket;
    let remaining = limit;
    class BlockedWebSocket {
      onerror: ((event: Event) => void) | null = null;
      onclose: ((event: Event) => void) | null = null;
      readyState = 3;
      constructor(url: string | URL, protocols?: string | string[]) {
        if (remaining-- > 0) {
          setTimeout(() => {
            this.onerror?.(new Event("error"));
            this.onclose?.(new Event("close"));
          }, 0);
          return;
        }
        return new RealWebSocket(url, protocols) as unknown as BlockedWebSocket;
      }
      close() {}
      send() {}
    }
    Object.assign(window, { WebSocket: BlockedWebSocket });
  }, count);

const openAndStart = async (page: Page, pageOrigin: string, firstText = "Hello 🏮") => {
  await page.goto(pageOrigin);
  const parts = chat(page);
  await expect(parts.launcher).toBeVisible();
  await parts.launcher.click();
  await parts.field.fill(firstText);
  await parts.send.click();
  await expect(parts.sent).toContainText("Sent", { timeout: 10_000 });
  return parts;
};

test("built app.js over real cross-origin WebSocket: auth, emoji + 100 KB both ways, and server end", async ({
  page,
}) => {
  const rig = await startLiveRig();
  try {
    expect(rig.pageOrigin).not.toBe(rig.apiOrigin);
    const parts = await openAndStart(page, rig.pageOrigin, "Hello over WS 🏮");
    await expect.poll(() => rig.transports.length, { timeout: 10_000 }).toBe(1);
    expect(rig.transports).toEqual(["websocket"]);
    expect(rig.auths[0]).toEqual({ widget_key: WIDGET_KEY, visitor_secret: rig.api.lead.secret });
    expect(problem("SocketAuth", rig.auths[0])).toBeNull();

    // 100 KB + emoji frame from server -> visitor, and 100 KB + emoji message.delivered + message.read back to server
    const largeId = `msg_ws_🏮_${"z".repeat(100_000)}`;
    const largeBody = `Reply 🏮✨ ${"a".repeat(100_000)}`;
    rig.pushMessage(largeBody, largeId);
    await expect(parts.received.last()).toContainText("Reply 🏮✨", { timeout: 10_000 });
    expect((await parts.received.last().textContent())!.length).toBeGreaterThan(100_000);
    await expect(parts.jump).toBeVisible();
    await parts.jump.click();

    await expect
      .poll(
        () =>
          rig.received.filter(
            ([name, frame]) =>
              (name === "message.delivered" || name === "message.read") &&
              (frame as { data?: { through_message_id?: string } })?.data?.through_message_id === largeId,
          ).length,
        { timeout: 10_000 },
      )
      .toBe(2);

    // Typing frame from visitor -> server
    await parts.field.fill("Typing check");
    await expect
      .poll(
        () =>
          rig.received.some(
            ([name, frame]) =>
              name === "typing.changed" && (frame as { data?: { typing?: boolean } })?.data?.typing === true,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);

    // Server ends the conversation
    const revoked = { event: "conversation.revoked", data: { code: "CONVERSATION_REVOKED" } };
    rig.lastSocket!.emit(revoked.event, revoked);
    rig.namespace.disconnectSockets();
    await expect(parts.host.locator(".ended")).toContainText("Your previous chat has ended.", { timeout: 10_000 });
  } finally {
    await rig.stop();
  }
});

test("the same referrer policy for every request", async ({ page }) => {
  const rig = await startLiveRig();
  try {
    await blockWebSockets(page, 999);
    const parts = await openAndStart(page, `${rig.pageOrigin}/orders/1?name=a`);
    await expect.poll(() => rig.transports).toEqual(["polling"]);
    await parts.field.fill("Typing goes over the socket");
    await expect.poll(() => rig.received.some(([name]) => name === "typing.changed")).toBe(true);
    expect([...rig.referrers]).toEqual([`${rig.pageOrigin}/`]);
  } finally {
    await rig.stop();
  }
});

test("built app.js over real long-polling: multi-packet batch, emoji + 100 KB both ways, and zero open requests on close", async ({
  page,
}) => {
  const rig = await startLiveRig();
  try {
    await blockWebSockets(page, 999);
    const parts = await openAndStart(page, rig.pageOrigin, "Hello over polling 🏮");
    await expect.poll(() => rig.transports.length, { timeout: 10_000 }).toBe(1);
    expect(rig.transports).toEqual(["polling"]);
    expect(rig.auths[0]).toEqual({ widget_key: WIDGET_KEY, visitor_secret: rig.api.lead.secret });
    expect(problem("SocketAuth", rig.auths[0])).toBeNull();

    // Several packets in one long-polling answer (emitted synchronously in one turn)
    for (let i = 1; i <= 5; i++) rig.pushMessage(`Batch packet ${i} 📦`);
    await expect(parts.received).toHaveCount(5, { timeout: 10_000 });
    await expect(parts.received.last()).toContainText("Batch packet 5 📦");

    // 100 KB + emoji both ways over fetch long-polling
    const largeId = `msg_poll_🏮_${"y".repeat(100_000)}`;
    const largeBody = `Polling reply 🏮🎉 ${"b".repeat(100_000)}`;
    rig.pushMessage(largeBody, largeId);
    await expect(parts.received).toHaveCount(6, { timeout: 10_000 });
    expect((await parts.received.last().textContent())!.length).toBeGreaterThan(100_000);
    // Scroll to the end of the 100 KB message so both message.delivered and message.read (100 KB + emoji) are sent
    await parts.host.locator(".conversation").evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect
      .poll(
        () =>
          rig.received.filter(
            ([name, frame]) =>
              (name === "message.delivered" || name === "message.read") &&
              (frame as { data?: { through_message_id?: string } })?.data?.through_message_id === largeId,
          ).length,
        { timeout: 10_000 },
      )
      .toBe(2);

    // 1. Closing while idle in long-polling aborts the open GET and leaves 0 open requests & 0 sessions
    await expect.poll(() => rig.openSocketRequests.size, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
    await parts.close.click();
    await expect.poll(() => rig.openSocketRequests.size, { timeout: 5_000 }).toBe(0);
    await expect.poll(() => rig.io.engine.clientsCount, { timeout: 5_000 }).toBe(0);

    // 2. Closing before the connection is ready: after the first delayed server answer returns, 0 open requests & 0 sessions
    rig.setSlowHandshake(400);
    await parts.launcher.click();
    await expect.poll(() => rig.openSocketRequests.size, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
    await parts.close.click();
    rig.setSlowHandshake(0);
    await expect.poll(() => rig.openSocketRequests.size, { timeout: 5_000 }).toBe(0);
    await expect.poll(() => rig.io.engine.clientsCount, { timeout: 5_000 }).toBe(0);

    // 3. Closing the page during long-polling leaves 0 open requests
    await parts.launcher.click();
    await expect.poll(() => rig.io.engine.clientsCount, { timeout: 10_000 }).toBe(1);
    await expect.poll(() => rig.openSocketRequests.size, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
    await page.close();
    await expect.poll(() => rig.openSocketRequests.size, { timeout: 5_000 }).toBe(0);
  } finally {
    await rig.stop();
  }
});

test("built app.js: a first answer over long-polling that cannot be read throws nothing on the page, and the next one connects", async ({
  page,
}) => {
  const rig = await startLiveRig();
  try {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await blockWebSockets(page, 999);
    let broken = 0;
    await page.route("**/socket.io/**", (route) =>
      broken++
        ? route.fallback()
        : route.fulfill({
            headers: { "Access-Control-Allow-Origin": "*" },
            contentType: "text/plain",
            body: "0not-json",
          }),
    );
    const parts = await openAndStart(page, rig.pageOrigin);
    await expect.poll(() => rig.transports, { timeout: 15_000 }).toEqual(["polling"]);
    rig.pushMessage("Connected after all");
    await expect(parts.received.last()).toHaveText("Connected after all");
    expect(errors).toEqual([]);
  } finally {
    await rig.stop();
  }
});

test("built app.js connects to an API whose address is an IPv6 number", async ({ page }) => {
  const rig = await startLiveRig();
  try {
    const tried: string[] = [];
    await page.exposeFunction("tried", (url: string) => tried.push(url));
    await page.addInitScript(() => {
      class NoSocket {
        constructor(url: string) {
          (window as unknown as { tried(url: string): void }).tried(url);
        }
        close() {}
      }
      Object.assign(window, { WebSocket: NoSocket });
    });
    // Nothing listens there: the page's requests go to the real API, and its socket only says where it wants to go
    const address = "http://[::1]:5999";
    await page.route(`${rig.pageOrigin}/`, async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, body: (await answer.text()).replace(rig.apiOrigin, address) });
    });
    await page.route(
      (url) => url.origin === address,
      async (route) =>
        route.fulfill({
          response: await route.fetch({ url: route.request().url().replace(address, rig.apiOrigin) }),
        }),
    );
    await openAndStart(page, `${rig.pageOrigin}/`);
    await expect.poll(() => tried[0]).toContain("ws://[::1]:5999/socket.io/?");
  } finally {
    // A request can still be on its way to the API that stops now
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await rig.stop();
  }
});

test("built app.js: fallback to long-polling, reconnect begins with WebSocket again, and refused session ends chat", async ({
  page,
}) => {
  const rig = await startLiveRig();
  try {
    // Only the first WebSocket attempt fails -> first connection falls back to polling and stays there
    await blockWebSockets(page, 1);
    const parts = await openAndStart(page, rig.pageOrigin, "Start with fallback");
    await expect.poll(() => rig.transports.length, { timeout: 10_000 }).toBe(1);
    expect(rig.transports).toEqual(["polling"]);

    rig.pushMessage("Arrived over polling");
    await expect(parts.received.last()).toHaveText("Arrived over polling", { timeout: 10_000 });

    // Server closes transport -> chat reconnects, and its next connection begins with WebSocket again
    rig.lastSocket!.conn.close();
    await expect.poll(() => rig.transports.length, { timeout: 15_000 }).toBe(2);
    expect(rig.transports).toEqual(["polling", "websocket"]);

    rig.pushMessage("Back on WebSocket");
    await expect(parts.received.last()).toHaveText("Back on WebSocket", { timeout: 10_000 });

    // Refused session on next open ends the conversation
    await parts.close.click();
    await expect.poll(() => rig.io.engine.clientsCount, { timeout: 5_000 }).toBe(0);
    rig.setRefuse("CONVERSATION_REVOKED");
    await parts.launcher.click();
    await expect(parts.host.locator(".ended")).toContainText("Your previous chat has ended.", { timeout: 10_000 });
  } finally {
    await rig.stop();
  }
});
