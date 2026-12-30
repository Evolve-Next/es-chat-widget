/**
 * The network between the pages of a test and the fake Web chat API: HTTP by request routing, and Socket.IO as far as
 * the widget speaks it. Several pages can share one network, as tabs of one browser do.
 */
import type { Page, Route, WebSocketRoute } from "@playwright/test";

import type { ServerSocket } from "../webchat/fake-api.ts";
import { FakeApi } from "../webchat/fake-api.ts";
import { bytes } from "./samples.ts";

export const API = "https://api.easysocial.in";
export const WIDGET_KEY = "wc_test";
export const TURNSTILE = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const STORAGE = "https://storage.example.com";
const PROOF = "https://challenges.cloudflare.com/proof";
const HEADERS = ["authorization", "x-widget-key", "content-type"];
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "Authorization, X-Widget-Key, Content-Type, x-goog-content-length-range",
  "access-control-allow-methods": "GET, POST, PUT, DELETE",
};

export class Network {
  api: FakeApi;
  /** The API can be reached. */
  isUp = true;
  /** Web sockets get through. Long-polling never does. */
  socketsWork = true;
  /** What Turnstile says: a proof, or an error. */
  verification: "passes" | "fails" | "is slow" = "passes";
  /** The storage answers once this is settled. */
  storage: Promise<unknown> = Promise.resolve();
  #lost: { route: string; what: "request" | "response" }[] = [];
  #sockets = new Set<() => void>();

  constructor(origin: string) {
    this.api = new FakeApi({ now: Date.now, keys: [WIDGET_KEY], origins: [origin] });
  }

  /** The next request to `route`, such as "POST /messages", never arrives, or its answer gets lost on the way back. */
  lose(what: "request" | "response", route: string, times = 1): void {
    for (let index = 0; index < times; index++) this.#lost.push({ what, route });
  }

  /** No answer to anything, and every socket breaks. */
  goDown(): void {
    this.isUp = false;
    this.breakSockets();
  }

  breakSockets(): void {
    for (const cut of [...this.#sockets]) cut();
  }

  /** @returns null when the request is not for the Visitor API */
  async answer(route: Route): Promise<unknown> {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.href === TURNSTILE) return route.fulfill({ contentType: "text/javascript", body: TURNSTILE_SCRIPT });
    if (url.href === PROOF) {
      if (this.verification === "is slow") return;
      return route.fulfill({ headers: CORS, json: this.#prove() });
    }
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    if (url.origin === STORAGE && this.isUp) return this.#store(route);
    if (!url.pathname.startsWith("/api/v1/webchat/") || !this.isUp) return route.abort("connectionrefused");
    const name = `${method} ${url.pathname.replace("/api/v1/webchat", "")}`;
    const index = this.#lost.findIndex((lost) => lost.route === name);
    const lost = index === -1 ? null : this.#lost.splice(index, 1)[0]!.what;
    if (lost === "request") return route.abort("connectionreset");
    const headers = await request.allHeaders();
    const { status, body, file } = this.api.handle({
      method,
      path: url.pathname + url.search,
      headers: Object.fromEntries(HEADERS.flatMap((header) => (headers[header] ? [[header, headers[header]]] : []))),
      origin: headers.origin ?? "",
      ...(request.postData() ? { body: request.postDataJSON() as unknown } : {}),
    });
    if (lost === "response") return route.abort("connectionreset");
    if (file) {
      const answer = { headers: { ...CORS, "content-type": file.type }, body: Buffer.from(file.content, "latin1") };
      return route.fulfill(answer).catch(() => {});
    }
    // The page may have gone meanwhile
    return route.fulfill({ status, headers: CORS, json: body }).catch(() => {});
  }

  /** The direct transfer of a file. transfer.spec.ts does it with a real server. */
  async #store(route: Route): Promise<unknown> {
    const { files } = this.api;
    const url = route.request().url();
    const headers = files.uploads.find((upload) => upload.url === url)?.headers ?? {};
    // Playwright WebKit does not show the body (transfer.spec.ts looks at it): then it counts as a picture
    const body = route.request().postDataBuffer();
    await this.storage;
    const status = files.put(url, headers, body?.length ?? 0, (body ?? bytes("photo.jpg")).toString("latin1"));
    return route.fulfill({ status, headers: CORS }).catch(() => {});
  }

  /** Socket.IO over a web socket: packets of Engine.IO 4 (first digit) and Socket.IO 5 (second digit). */
  async routeSockets(page: Page, origin: string): Promise<void> {
    await page.routeWebSocket(/\/socket\.io\//, (socket) => {
      if (!this.isUp || !this.socketsWork) return void socket.close();
      this.#speak(socket, origin);
    });
  }

  #speak(socket: WebSocketRoute, origin: string): void {
    let server: ServerSocket | null = null;
    // Must not keep a script alive that has ended: a page that closes does not always say so
    const ping = setInterval(() => socket.send("2"), 20_000).unref();
    const end = () => {
      clearInterval(ping);
      this.#sockets.delete(cut);
      server?.close();
      server = null;
    };
    const cut = () => {
      end();
      void socket.close();
    };
    this.#sockets.add(cut);
    socket.onClose(end);
    socket.onMessage((message) => {
      const packet = /^(\d)(\d?)(?:\/webchat,)?(.*)$/s.exec(String(message));
      if (!packet) return;
      const [, engine, kind, data] = packet;
      if (engine !== "4") return;
      if (kind === "0") {
        const inbox: string[] = [];
        const send = (text: string) => (server ? socket.send(text) : inbox.push(text));
        const result = this.api.connect(JSON.parse(data!), origin, {
          frame: (frame) => send(`42/webchat,${JSON.stringify([frame.event, frame])}`),
          closed: (byServer) => {
            if (byServer) socket.send("41/webchat,");
            cut();
          },
        });
        if (!("receive" in result)) return socket.send(`44/webchat,${JSON.stringify(result)}`);
        server = result as ServerSocket;
        socket.send('40/webchat,{"sid":"socket"}');
        inbox.forEach((text) => socket.send(text));
      } else if (kind === "2") {
        server?.receive((JSON.parse(data!) as unknown[])[1]);
      } else if (kind === "1") end();
    });
    socket.send('0{"sid":"engine","upgrades":[],"pingInterval":25000,"pingTimeout":60000,"maxPayload":1000000}');
  }

  #prove(): string | null {
    if (this.verification === "fails") return null;
    const proof = `0.proof-${this.api.proofs.size}`;
    this.api.proofs.add(proof);
    return proof;
  }
}

/** A stand-in for Cloudflare's script. */
const TURNSTILE_SCRIPT = `window.turnstile = {
  render(element, options) {
    fetch("${PROOF}").then((answer) => answer.json()).then((proof) =>
      proof ? options.callback(proof) : options["error-callback"]());
    return "1";
  },
  remove() {},
};`;
