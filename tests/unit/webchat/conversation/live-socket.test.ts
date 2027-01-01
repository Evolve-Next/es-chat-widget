// @vitest-environment node
/** The real Socket.IO client against a real Socket.IO server, for what the simulated socket cannot prove. */
import { createServer } from "node:http";
import type { ServerOptions } from "socket.io";
import { Server } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { socketIoSocket } from "../../../../src/webchat/contract/live-socket";
import type { LiveSocket } from "../../../../src/webchat/conversation/ports";
import { examples, problem } from "../../../webchat/fake-api";

const PORT = 5534;
const SECRET = "s".repeat(43);
type Transport = "websocket" | "polling";

let stop: () => Promise<void>;
let sockets: LiveSocket[];
beforeEach(() => {
  sockets = [];
  stop = async () => {};
});
afterEach(async () => {
  for (const socket of sockets) socket.close();
  await stop();
});

const serve = async (transports: Transport[], refuse?: string, options: Partial<ServerOptions> = {}) => {
  const http = createServer();
  const io = new Server(http, { path: "/socket.io", transports, cors: { origin: "*" }, ...options });
  const auths: unknown[] = [];
  const received: unknown[] = [];
  const used: string[] = [];
  const namespace = io.of("/webchat");
  namespace.use((socket, next) => {
    auths.push(socket.handshake.auth);
    if (!refuse) return next();
    const { message, data } = examples<{ message: string; data: unknown }>("socket.connect_errors")[refuse]!;
    next(Object.assign(new Error(message), { data }));
  });
  namespace.on("connection", (socket) => {
    used.push(socket.conn.transport.name);
    socket.onAny((name: string, frame: unknown) => received.push([name, frame]));
    for (const frame of Object.values(examples("socket.server_events"))) socket.emit(frame.event as string, frame);
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(PORT, "127.0.0.1", resolve);
  });
  stop = () => io.close();
  return { url: `http://127.0.0.1:${PORT}`, auths, received, used, namespace, io };
};

const connect = (url: string) => {
  const events: [string, unknown?][] = [];
  const socket = socketIoSocket(url, "wc_7kP9mX2q")(SECRET, {
    connected: () => events.push(["connected"]),
    frame: (frame) => events.push(["frame", frame]),
    refused: (failure) => events.push(["refused", failure]),
    lost: (isReplaced) => events.push(["lost", isReplaced]),
  });
  sockets.push(socket);
  return { socket, events };
};

/** Real connections: a busy machine needs a while. */
const PATIENCE = { timeout: 10_000 };
vi.setConfig({ testTimeout: 30_000 });

describe("the Visitor socket", () => {
  it.each<[string, Transport[], string]>([
    ["a WebSocket", ["websocket", "polling"], "websocket"],
    ["long-polling where WebSockets do not get through", ["polling"], "polling"],
  ])("uses %s", async (_, transports, expected) => {
    const server = await serve(transports);
    const { socket, events } = connect(server.url);
    const frames = Object.values(examples("socket.server_events"));
    await expect.poll(() => events.length, PATIENCE).toBe(frames.length + 1);
    expect(events).toEqual([["connected"], ...frames.map((frame) => ["frame", frame])]);
    expect(server.used).toEqual([expected]);
    expect(server.auths).toEqual([{ widget_key: "wc_7kP9mX2q", visitor_secret: SECRET }]);
    expect(problem("SocketAuth", server.auths[0])).toBeNull();

    socket.send({ event: "message.read", data: { through_message_id: "msg_8f31" } });
    await expect
      .poll(() => server.received, PATIENCE)
      .toEqual([["message.read", examples("socket.visitor_events").message_read]]);

    server.namespace.disconnectSockets(true);
    await expect.poll(() => events.at(-1), PATIENCE).toEqual(["lost", true]);
  });

  describe("says how it ended", () => {
    type Running = Awaited<ReturnType<typeof serve>>;
    interface Engine {
      clients: Record<string, { sendPacket(): void }>;
    }
    const quick = { pingInterval: 150, pingTimeout: 150 };
    it.each<[string, Partial<ServerOptions>, (server: Running) => void, boolean]>([
      ["the place went to another tab", {}, ({ namespace }) => namespace.disconnectSockets(), true],
      ["a deployment closed the transport", {}, ({ io }) => io.engine.close(), false],
      [
        "the network is gone without a word: ping timeout",
        quick,
        // The API's pings no longer get through
        ({ io }) => {
          for (const client of Object.values((io.engine as unknown as Engine).clients)) {
            client.sendPacket = () => {};
          }
        },
        false,
      ],
    ])("%s", async (_, options, end, isReplaced) => {
      const server = await serve(["websocket"], undefined, options);
      const { events } = connect(server.url);
      await expect.poll(() => events.length, PATIENCE).toBeGreaterThan(1);
      end(server);
      await expect.poll(() => events.at(-1), PATIENCE).toEqual(["lost", isReplaced]);
      expect(events.filter(([name]) => name === "lost")).toHaveLength(1);
    });

    it("access ended: conversation.revoked comes before the end", async () => {
      const server = await serve(["websocket"]);
      const { events } = connect(server.url);
      await expect.poll(() => events.length, PATIENCE).toBeGreaterThan(1);
      const revoked = { event: "conversation.revoked", data: { code: "CONVERSATION_REVOKED" } };
      server.namespace.emit(revoked.event, revoked);
      server.namespace.disconnectSockets();
      await expect.poll(() => events.at(-1), PATIENCE).toEqual(["lost", true]);
      expect(events.at(-2)).toEqual(["frame", revoked]);
    });
  });

  it.each([
    ["CONVERSATION_EXPIRED", { verdict: "expired", retryAfterMs: 0 }],
    ["SERVICE_UNAVAILABLE", { verdict: "transient", retryAfterMs: 5000 }],
  ])("passes on the refusal %s", async (code, expected) => {
    const server = await serve(["websocket"], code);
    const { events } = connect(server.url);
    await expect.poll(() => events, PATIENCE).toEqual([["refused", expect.objectContaining({ code, ...expected })]]);
  });

  it("says that nobody answered, once, and does not try again by itself", async () => {
    const server = await serve(["websocket"]);
    await stop();
    stop = async () => {};
    const { events } = connect(server.url);
    await expect.poll(() => events.length, PATIENCE).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(events).toEqual([["refused", expect.objectContaining({ verdict: "transient", code: "NETWORK" })]]);
  });

  it("is silent once it is closed", async () => {
    const server = await serve(["websocket"]);
    const { socket, events } = connect(server.url);
    await expect.poll(() => events.length, PATIENCE).toBeGreaterThan(1);
    const before = events.length;
    socket.close();
    await expect.poll(() => server.namespace.sockets.size, PATIENCE).toBe(0);
    expect(events).toHaveLength(before);
  });

  it("the connection breaks before the namespace answered: says so (L19)", async () => {
    const http = createServer();
    const io = new Server(http, { path: "/socket.io", transports: ["websocket"], cors: { origin: "*" } });
    let asked = 0;
    // An API that is too busy to look the credential up, and is then stopped
    io.of("/webchat").use(() => void asked++);
    await new Promise<void>((resolve) => http.listen(PORT, "127.0.0.1", resolve));
    stop = () => io.close();
    const { events } = connect(`http://127.0.0.1:${PORT}`);
    await expect.poll(() => asked, PATIENCE).toBe(1);
    io.engine.close();
    await expect
      .poll(() => events, PATIENCE)
      .toEqual([["refused", expect.objectContaining({ verdict: "transient", code: "NETWORK", retryAfterMs: 0 })]]);
  });

  it.each<Transport>(["websocket", "polling"])(
    "the API closes a connection that it does not understand, without a word (%s): as if nobody answered, once",
    async (transport) => {
      const server = await serve([transport], undefined, { connectTimeout: 1000 });
      // The namespace never lets it in, and the server closes what has not joined one in time
      server.namespace.use(() => {});
      const { events } = connect(server.url);
      await expect.poll(() => events.length, PATIENCE).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(events).toEqual([
        ["refused", expect.objectContaining({ verdict: "transient", code: "NETWORK", retryAfterMs: 0 })],
      ]);
      expect(server.auths).toHaveLength(1);
    },
  );

  it.each<Transport>(["websocket", "polling"])("closed before %s is ready: nothing stays open", async (transport) => {
    let answer: (() => void) | undefined;
    const server = await serve([transport], undefined, {
      allowRequest: (request, decide) => {
        if (request.url?.includes(`transport=${transport}`)) answer = () => decide(null, true);
        else decide("not this one", false);
      },
    });
    const { socket, events } = connect(server.url);
    await expect.poll(() => answer, PATIENCE).toBeDefined();
    socket.close();
    answer!();
    // Left alone, the library would now finish connecting for nobody
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.io.engine.clientsCount).toBe(0);
    expect(events).toEqual([]);
  });
});
