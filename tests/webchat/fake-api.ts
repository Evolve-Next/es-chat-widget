/**
 * A Web chat API in memory: the HTTP routes and the socket of the pinned contract, for tests without a server.
 *
 * It is strict. Every request and every socket frame is checked against the pinned schemas, every answer too, and what
 * breaks the contract lands in `violations`: a test ends with `expect(api.violations).toEqual([])`. Refusals and other
 * fixed answers are the pinned examples themselves.
 *
 * `handle` and `connect` know nothing about fetch, Playwright or Socket.IO, so each kind of test can put its own network
 * in front.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ValidateFunction } from "ajv/dist/2020.js";
import { Ajv2020 } from "ajv/dist/2020.js";

import { FakeFiles } from "./fake-files.ts";

type Json = Record<string, unknown>;

const contract = join(dirname(fileURLToPath(import.meta.url)), "../../contract/webchat/v1/");
const load = (file: string): Json => JSON.parse(readFileSync(contract + file, "utf8")) as Json;
/** The pinned examples of one file, by name. */
export const examples = <T = Json>(file: string): Record<string, T> =>
  load(`fixtures/visitor/${file}.json`) as Record<string, T>;

const errors = examples("errors");
const connectErrors = examples("socket.connect_errors");
/** What an API answers for a route that it does not have, without a code. Also for `refuseNext`. */
export const NO_ROUTE = "route_not_deployed";

interface Operation {
  parameters?: { name: string; in: string; required: boolean }[];
  requestBody?: { content: { "application/json": { schema: { $ref: string } } } };
  responses: Record<string, { content?: { "application/json"?: { schema: { $ref: string } } } }>;
  "x-error-codes": string[];
}
const operations = load("openapi.json").paths as Record<string, Record<string, Operation>>;

const ajv = new Ajv2020({ strict: false });
ajv.addSchema(load("schemas.json"), "schemas.json");
const validators = new Map<string, ValidateFunction>();
/** @returns what is wrong with `value`, or null */
export const problem = (schema: string, value: unknown): string | null => {
  const ref = schema.includes("#") ? schema.replace(/^\.\//, "") : `schemas.json#/$defs/${schema}`;
  let validate = validators.get(ref);
  if (!validate) validators.set(ref, (validate = ajv.compile({ $ref: ref })));
  return validate(value) ? null : `${ref}: ${ajv.errorsText(validate.errors)} in ${JSON.stringify(value)}`;
};

const BASE = "/api/v1/webchat";
const MAX_SOCKETS = 5;
const MAX_EVENTS = 20;
const EVENTS_MS = 10_000;
const DAY_MS = 86_400_000;
const SECRET = /^[A-Za-z0-9_-]{43,128}$/;

export interface ApiRequest {
  method: string;
  /** With the query. */
  path: string;
  /** Names in lower case. */
  headers: Record<string, string>;
  origin: string;
  body?: unknown;
}
export interface ApiAnswer {
  status: number;
  body: Json;
  /** Of a file, which has no JSON. */
  file?: { type: string; content: string };
}

export interface SocketClient {
  frame(frame: Json): void;
  /** The connection ends. `byServer`: the API says so itself, otherwise the transport is closed. */
  closed(byServer: boolean): void;
}
export interface ServerSocket {
  receive(frame: unknown): void;
  close(): void;
}

export interface FakeMessage extends Json {
  id: string;
  sender: "business" | "visitor";
  created_at: string;
  type: string;
}

export interface FakeLead {
  id: string;
  business: Business;
  origin: string;
  secret: string;
  over: "CONVERSATION_EXPIRED" | "CONVERSATION_REVOKED" | null;
  messages: FakeMessage[];
  events: Json[];
  /** Sequence of the change that created a message, by its ID. */
  createdBy: Map<string, number>;
  receipts: Record<"business" | "visitor", { delivered: string | null; read: string | null }>;
  /** Acceptances by client message ID, for replays. */
  accepted: Map<string, { content: string; answer: ApiAnswer }>;
  acceptedAt: number[];
  lastMessageAt: number;
  sockets: Set<SocketClient>;
  heartbeats: Json[];
}

interface Business {
  keys: string[];
  origins: string[];
  enabled: boolean;
  /** Can take messages. */
  isAvailable: boolean;
  /** Can take new conversations. */
  isBelowDailyCap: boolean;
  needsVerification: boolean;
  /** Visitors can upload files. */
  takesUploads: boolean;
}

export class FakeApi {
  /** What the widget did against the contract. */
  violations: string[] = [];
  requests: (ApiRequest & { at: number; status: number })[] = [];
  leads: FakeLead[] = [];
  businesses: Business[];
  /** Routes that this API is too old for, such as "GET /unread", and "socket". */
  missing = new Set<string>();
  /** Socket events beyond the limit: the API says nothing about them. */
  ignored: Json[] = [];
  /** Ignores every event, as beyond the limit. */
  isDeaf = false;
  proofs = new Set<string>();
  usedProofs = new Set<string>();
  /** Uploads, the storage behind them, and the files of all conversations. */
  files: FakeFiles;

  #now: () => number;
  #ids = 0;
  #cursors = new Map<string, { lead: FakeLead; kind: "events" | "messages"; position: number }>();
  #tombstones = new Set<string>();
  #refusals: { route: string; name: string }[] = [];

  constructor(options: { now: () => number; keys?: string[]; origins?: string[] }) {
    this.#now = options.now;
    this.files = new FakeFiles(options.now, this.violations);
    this.businesses = [this.addBusiness(options.keys ?? ["wc_7kP9mX2q"], options.origins ?? ["https://example.com"])];
  }

  get business(): Business {
    return this.businesses[0]!;
  }

  /** The only conversation there is. */
  get lead(): FakeLead {
    if (this.leads.length !== 1) throw new Error(`There are ${this.leads.length} Leads`);
    return this.leads[0]!;
  }

  addBusiness(keys: string[], origins: string[]): Business {
    const business: Business = {
      keys,
      origins,
      enabled: true,
      isAvailable: true,
      isBelowDailyCap: true,
      needsVerification: false,
      takesUploads: true,
    };
    (this.businesses ??= []).push(business);
    return business;
  }

  /** Answers the next requests to `route`, such as "POST /messages", with a pinned example of errors.json. */
  refuseNext(route: string, name: string, times = 1): void {
    if (!errors[name] && name !== NO_ROUTE) throw new Error(`No example ${name}`);
    for (let index = 0; index < times; index++) this.#refusals.push({ route, name });
  }

  refuseNothing(): void {
    this.#refusals = [];
  }

  /** `route` as in "GET /messages", without a query. */
  count(route: string): number {
    return this.requests.filter((request) => routeOf(request) === route).length;
  }

  handle(request: ApiRequest): ApiAnswer {
    const answer = this.#answer(request);
    this.requests.push({ ...request, at: this.#now(), status: answer.status });
    const operation = this.#operation(request);
    if (operation && !answer.file && answer.body !== noRoute.body) {
      const schema = operation.responses[answer.status]?.content?.["application/json"]?.schema.$ref;
      const code = (answer.body.payload as Json | undefined)?.code;
      if (!schema) throw new Error(`The contract has no ${answer.status} for ${request.method} ${request.path}`);
      if (code && !operation["x-error-codes"].includes(code as string)) {
        throw new Error(`The contract has no ${code} for ${request.method} ${request.path}`);
      }
      const wrong = problem(schema, answer.body);
      if (wrong) throw new Error(`Fake answer: ${wrong}`);
    }
    // As over the wire: nobody shares objects with the API
    return structuredClone(answer);
  }

  /** @returns the socket, or the `connect_error` */
  connect(auth: unknown, origin: string, client: SocketClient): ServerSocket | Json {
    const wrong = problem("SocketAuth", auth);
    if (wrong) this.violations.push(wrong);
    const { widget_key: key, visitor_secret: secret } = auth as Record<string, string>;
    const business = this.businesses.find(({ keys }) => keys.includes(key!));
    if (this.missing.has("socket")) return { message: "Not found", data: { status: 404 } };
    const refused = this.#access(business, origin) ?? this.#find(business!, origin, secret!);
    if (typeof refused === "string") return connectErrors[refused]!;
    const lead = refused;
    lead.sockets.add(client);
    if (lead.sockets.size > MAX_SOCKETS) this.#close(lead, [...lead.sockets][0]!);
    const send = (frame: Json) => this.#frame(client, frame);
    const heard: number[] = [];
    send({ event: "conversation.ready", data: { cursor: this.#cursor(lead, "events"), sequence: lead.events.length } });
    return {
      receive: (frame) => {
        const isWrong = problem("SocketVisitorEvent", frame);
        if (isWrong) return void this.violations.push(isWrong);
        if (!lead.sockets.has(client)) return;
        if (this.isDeaf) return;
        const now = this.#now();
        while (heard[0]! <= now - EVENTS_MS) heard.shift();
        if (heard.push(now) > MAX_EVENTS) return void this.ignored.push(frame as Json);
        const { event, data } = frame as { event: string; data: Json };
        if (event === "presence.heartbeat") lead.heartbeats.push({ ...data, at: this.#now() });
        if (event === "message.delivered") this.#move(lead, "visitor", "delivered", data.through_message_id as string);
        if (event === "message.read") this.#move(lead, "visitor", "read", data.through_message_id as string);
      },
      close: () => void lead.sockets.delete(client),
    };
  }

  // What happens on the other side

  /** The team or a bot writes. `content` as in `VisitorMessage`; a string is a text. */
  say(lead: FakeLead, content: string | Json): FakeMessage {
    return this.#create(lead, {
      sender: "business",
      ...(typeof content === "string" ? { type: "text", text: { body: content } } : content),
    });
  }

  react(lead: FakeLead, messageId: string, emoji: string): void {
    this.#record(lead, "message.reaction", { message_id: messageId, sender: "business", emoji });
  }

  /** The team received or read up to this message. */
  receipt(lead: FakeLead, kind: "delivered" | "read", messageId: string): void {
    this.#move(lead, "business", kind, messageId);
  }

  signal(lead: FakeLead, frame: Json): void {
    for (const client of [...lead.sockets]) this.#frame(client, frame);
  }

  /** Records any durable change, also one that the widget does not know. */
  record(lead: FakeLead, event: string, data: Json): void {
    this.#record(lead, event, data);
  }

  end(lead: FakeLead, code: "CONVERSATION_EXPIRED" | "CONVERSATION_REVOKED"): void {
    lead.over = code;
    this.files.revoke(lead);
    this.signal(lead, { event: "conversation.revoked", data: { code } });
    for (const client of [...lead.sockets]) this.#close(lead, client);
  }

  /** Every connection breaks, as in a deployment. */
  disconnect(lead: FakeLead): void {
    for (const client of [...lead.sockets]) {
      lead.sockets.delete(client);
      client.closed(false);
    }
  }

  /** The places of all tabs go to newer ones. */
  replace(lead: FakeLead): void {
    for (const client of [...lead.sockets]) this.#close(lead, client);
  }

  /** The API ends one connection itself. */
  #close(lead: FakeLead, client: SocketClient): void {
    lead.sockets.delete(client);
    client.closed(true);
  }

  /** Event cursors of now are too old from here on. */
  expireCursors(kind: "events" | "messages" = "events"): void {
    for (const [cursor, entry] of this.#cursors) if (entry.kind === kind) this.#cursors.delete(cursor);
  }

  unread(lead: FakeLead): number {
    const read = lead.messages.findIndex(({ id }) => id === lead.receipts.visitor.read);
    return lead.messages.slice(read + 1).filter(({ sender }) => sender === "business").length;
  }

  // HTTP

  #operation(request: ApiRequest): Operation | undefined {
    const template = `${BASE}${routeOf(request).split(" ")[1]!}`
      .replace("uploads/:id", "uploads/{uploadId}")
      .replace("files/:id", "files/{fileId}");
    return operations[template]?.[request.method.toLowerCase()];
  }

  #answer(request: ApiRequest): ApiAnswer {
    const { headers, origin, method } = request;
    const operation = this.#operation(request);
    const complain = (text: string) => {
      this.violations.push(`${method} ${request.path}: ${text}`);
      return refusal("INVALID_REQUEST");
    };
    if (!operation) {
      this.violations.push(`${method} ${request.path}: no such route`);
      return noRoute;
    }
    const url = new URL(request.path, "https://api.test");
    for (const name of Object.keys(headers)) {
      if (!["authorization", "x-widget-key", "content-type", "range"].includes(name)) return complain(`header ${name}`);
    }
    for (const name of url.searchParams.keys()) {
      if (!operation.parameters?.some((parameter) => parameter.name === name)) return complain(`query ${name}`);
    }
    for (const { name, required, in: place } of operation.parameters ?? []) {
      if (place === "query" && required && !url.searchParams.has(name)) return complain(`no ${name}`);
    }
    const key = headers["x-widget-key"];
    if (!key) return complain("no widget key");
    const route = routeOf(request);
    const secret = headers.authorization?.replace(/^Bearer /, "");
    if (secret && !SECRET.test(secret)) return complain("secret");
    if (secret && decodeURIComponent(request.path).includes(secret)) return complain("secret in the address");
    if (!secret && route !== "GET /settings" && route !== "GET /availability") return complain("no secret");
    const schema = operation.requestBody?.content["application/json"].schema.$ref;
    if (schema) {
      const wrong = problem(schema, request.body) ?? unknownField(request.body as Json);
      if (wrong) return complain(wrong);
      if (headers["content-type"] !== "application/json") return complain("content type");
    } else if (request.body !== undefined) return complain("a body");

    if (this.missing.has(route)) return noRoute;
    const planned = this.#refusals.findIndex((next) => next.route === route);
    if (planned !== -1) return refusal(this.#refusals.splice(planned, 1)[0]!.name);

    const business = this.businesses.find(({ keys }) => keys.includes(key));
    // Only here an outsider and a switched-off channel differ: a reset always works
    if (route === "DELETE /conversation") {
      if (!business) return refusal("CHANNEL_DISABLED");
      if (!business.origins.includes(origin)) return refusal("ORIGIN_NOT_ALLOWED");
      return this.#revoke(business, origin, secret!);
    }
    const denied = this.#access(business, origin);
    if (denied) return refusal(denied);
    if (route === "GET /settings") return { status: 200, body: examples("settings").full ?? {} };
    if (route === "GET /availability" && !secret) {
      const { isAvailable, isBelowDailyCap } = business!;
      return pinned("availability", isAvailable && isBelowDailyCap ? "new_visitor" : "daily_cap_new_visitor");
    }
    if (route === "POST /conversations") return this.#start(business!, origin, secret!, request.body as Json);

    const lead = this.#find(business!, origin, secret!);
    if (typeof lead === "string") return refusal(lead);
    switch (route) {
      case "GET /availability":
        if (!business!.isAvailable) return pinned("availability", "unfunded_existing_chat");
        if (!business!.takesUploads) return pinned("availability", "uploads_off");
        return pinned("availability", business!.isBelowDailyCap ? "decision_example" : "daily_cap_existing_chat");
      case "GET /conversation":
        return this.#conversation(lead);
      case "GET /unread":
        return success(200, { unread_count: this.unread(lead), last_message_id: lead.messages.at(-1)?.id ?? null });
      case "GET /messages":
        return this.#history(lead, url.searchParams);
      case "GET /events":
        return this.#events(lead, url.searchParams.get("after")!);
      case "POST /messages":
        return this.#accept(lead, request.body as Json);
    }
    const outcome = this.files.handle(route, lead, request.path.split("/")[5] ?? "", request.body as Json);
    if (typeof outcome === "string") return refusal(outcome);
    if (outcome) return "content" in outcome ? { status: 200, body: {}, file: outcome } : outcome;
    throw new Error(`The fake has no ${route}`);
  }

  #access(business: Business | undefined, origin: string): string | null {
    if (!business?.enabled) return "CHANNEL_DISABLED";
    return business.origins.includes(origin) ? null : "ORIGIN_NOT_ALLOWED";
  }

  #find(business: Business, origin: string, secret: string): FakeLead | string {
    const lead = this.leads.find(
      (candidate) => candidate.business === business && candidate.origin === origin && candidate.secret === secret,
    );
    if (!lead) return this.#tombstones.has(secret) ? "CONVERSATION_REVOKED" : "INVALID_CREDENTIAL";
    if (!lead.over && this.#now() - lead.lastMessageAt > 30 * DAY_MS) lead.over = "CONVERSATION_EXPIRED";
    return lead.over ?? lead;
  }

  #revoke(business: Business, origin: string, secret: string): ApiAnswer {
    const lead = this.#find(business, origin, secret);
    this.#tombstones.add(secret);
    if (typeof lead !== "string") this.end(lead, "CONVERSATION_REVOKED");
    return pinned("reset", "reset");
  }

  #start(business: Business, origin: string, secret: string, body: Json): ApiAnswer {
    const known = this.#find(business, origin, secret);
    if (typeof known !== "string") return this.#accept(known, body);
    if (known !== "INVALID_CREDENTIAL") return refusal(known);
    if (business.needsVerification) {
      const token = (body.verification as Json | undefined)?.token as string | undefined;
      if (!token) return refusal("VERIFICATION_REQUIRED");
      if (!this.proofs.has(token) || this.usedProofs.has(token)) return refusal("VERIFICATION_FAILED");
      this.usedProofs.add(token);
    }
    if (!business.isAvailable || !business.isBelowDailyCap) return refusal("CHAT_UNAVAILABLE");
    const lead: FakeLead = {
      id: this.#id("lead"),
      business,
      origin,
      secret,
      over: null,
      messages: [],
      events: [],
      createdBy: new Map(),
      receipts: { business: { delivered: null, read: null }, visitor: { delivered: null, read: null } },
      accepted: new Map(),
      acceptedAt: [],
      lastMessageAt: this.#now(),
      sockets: new Set(),
      heartbeats: [],
    };
    this.leads.push(lead);
    return this.#accept(lead, body);
  }

  #accept(lead: FakeLead, body: Json): ApiAnswer {
    const clientId = body.client_message_id as string;
    // Neither counts when two requests are compared
    const content = without(body, "client_message_id", "context", "verification");
    const known = lead.accepted.get(clientId);
    if (known) {
      return known.content === JSON.stringify(content) ? known.answer : refusal("MESSAGE_ID_CONFLICT");
    }
    if (!lead.business.isAvailable && content.type !== "reaction") return refusal("CHAT_UNAVAILABLE");
    lead.acceptedAt = lead.acceptedAt.filter((at) => at > this.#now() - 60_000);
    if (lead.acceptedAt.length >= 20) {
      const answer = refusal("MESSAGE_RATE_LIMITED");
      const wait = Math.ceil((lead.acceptedAt[0]! + 60_000 - this.#now()) / 1000) || 1;
      return { ...answer, body: { ...answer.body, payload: { code: "MESSAGE_RATE_LIMITED", retry_after: wait } } };
    }
    const stored = this.#store(lead, clientId, content);
    if ("refused" in stored) return stored.refused;
    lead.acceptedAt.push(this.#now());
    const answer = success(201, { message_id: stored.id, client_message_id: clientId, accepted_at: this.#time() });
    lead.accepted.set(clientId, { content: JSON.stringify(content), answer });
    return answer;
  }

  #store(lead: FakeLead, clientId: string, content: Json): { id: string } | { refused: ApiAnswer } {
    if (content.type === "reaction") {
      const { message_id: id, emoji } = content.reaction as { message_id: string; emoji: string };
      if (!lead.messages.some((message) => message.id === id)) {
        return { refused: refusalCase("reaction_missing") };
      }
      this.#record(lead, "message.reaction", { message_id: id, sender: "visitor", emoji });
      return { id };
    }
    if (content.type !== "interactive") {
      if (["image", "video", "audio", "document"].includes(content.type as string)) {
        const kind = content.type as string;
        const media = this.files.attach(lead, content[kind] as Json);
        if (typeof media === "string") return { refused: refusal(media) };
        content = { ...content, [kind]: media };
      }
      return this.#create(lead, { ...content, sender: "visitor", client_message_id: clientId });
    }
    const prompt = lead.messages.find(({ id }) => id === content.reply_to);
    const asked = prompt?.interactive as Json | undefined;
    if (!asked || (asked.state ?? "open") !== "open") return { refused: refusal("STALE_INTERACTION") };
    const { type } = content.interactive as { type: string };
    const { id: optionId } = (content.interactive as Record<string, Json>)[type]!;
    return this.#create(
      lead,
      {
        ...content,
        interactive: { type, [type]: { id: optionId, title: titleOf(asked, optionId as string) } },
        sender: "visitor",
        client_message_id: clientId,
      },
      [prompt!.id],
    );
  }

  #create(lead: FakeLead, content: Json, closed: string[] = []): FakeMessage {
    const message = { id: this.#id("msg"), created_at: this.#time(), ...content } as FakeMessage;
    lead.messages.push(message);
    lead.lastMessageAt = this.#now();
    for (const id of closed) {
      const prompt = lead.messages.find((candidate) => candidate.id === id)!;
      const reply = content.interactive as Record<string, Json>;
      const chosen = reply[reply.type as unknown as string]!.id;
      prompt.interactive = { ...(prompt.interactive as Json), state: "answered", selected_option_id: chosen };
    }
    this.#record(lead, "message.created", structuredClone(message), closed);
    lead.createdBy.set(message.id, lead.events.length);
    return message;
  }

  #record(lead: FakeLead, event: string, data: Json, closed: string[] = []): void {
    if (event === "message.reaction") {
      const message = lead.messages.find(({ id }) => id === data.message_id)!;
      const others = ((message.reactions ?? []) as Json[]).filter(({ sender }) => sender !== data.sender);
      message.reactions = data.emoji ? [...others, { sender: data.sender, emoji: data.emoji }] : others;
    }
    const durable: Json = {
      event,
      event_id: this.#id("evt"),
      sequence: lead.events.length + 1,
      occurred_at: this.#time(),
      ...(closed.length ? { closed_message_ids: closed } : {}),
      data,
    };
    const wrong = problem("DurableEvent", durable);
    if (wrong) throw new Error(`Fake event: ${wrong}`);
    lead.events.push(durable);
    // The socket carries only the events that v1 knows
    if (!problem("SocketServerEvent", durable)) this.signal(lead, durable);
  }

  #move(lead: FakeLead, side: "business" | "visitor", kind: "delivered" | "read", messageId: string): void {
    const indexOf = (id: string | null) => lead.messages.findIndex((message) => message.id === id);
    if (indexOf(messageId) <= indexOf(lead.receipts[side][kind])) return;
    lead.receipts[side][kind] = messageId;
    this.#record(lead, `message.${kind}`, { side, through_message_id: messageId, [`${kind}_at`]: this.#time() });
  }

  #conversation(lead: FakeLead): ApiAnswer {
    const position = ({ delivered, read }: { delivered: string | null; read: string | null }) => ({
      delivered_through_message_id: delivered,
      read_through_message_id: read,
    });
    return success(200, {
      state: "active",
      expires_at: new Date(lead.lastMessageAt + 30 * DAY_MS).toISOString(),
      unread_count: this.unread(lead),
      can_send: lead.business.isAvailable,
      can_upload: lead.business.isAvailable && lead.business.takesUploads,
      last_message_id: lead.messages.at(-1)?.id ?? null,
      event_cursor: this.#cursor(lead, "events"),
      event_sequence: lead.events.length,
      receipts: { business: position(lead.receipts.business), visitor: position(lead.receipts.visitor) },
    });
  }

  #history(lead: FakeLead, query: URLSearchParams): ApiAnswer {
    const limit = Number(query.get("limit") ?? 30);
    let end = lead.messages.length;
    const before = query.get("before");
    if (before) {
      const cursor = this.#cursors.get(before);
      if (cursor?.lead !== lead || cursor.kind !== "messages") return refusal("CURSOR_EXPIRED");
      end = cursor.position;
    }
    const start = Math.max(end - limit, 0);
    return success(200, {
      messages: lead.messages.slice(start, end),
      pagination: {
        has_older: start > 0,
        before: start > 0 ? this.#cursor(lead, "messages", start) : null,
        after: this.#cursor(lead, "messages", end),
      },
    });
  }

  #events(lead: FakeLead, after: string): ApiAnswer {
    const cursor = this.#cursors.get(after);
    if (cursor?.lead !== lead || cursor.kind !== "events") return refusal("CURSOR_EXPIRED");
    // Small pages, so that every test with a gap turns them
    const events = lead.events.slice(cursor.position, cursor.position + 3);
    const end = cursor.position + events.length;
    return success(200, {
      events,
      pagination: { after: this.#cursor(lead, "events", end), has_more: end < lead.events.length },
    });
  }

  #cursor(lead: FakeLead, kind: "events" | "messages", position = lead.events.length): string {
    const cursor = `cur_${createHash("sha256").update(`${lead.id}${kind}${position}`).digest("hex").slice(0, 12)}`;
    this.#cursors.set(cursor, { lead, kind, position });
    return cursor;
  }

  #frame(client: SocketClient, frame: Json): void {
    const wrong = problem("SocketServerEvent", frame);
    if (wrong) throw new Error(`Fake frame: ${wrong}`);
    client.frame(structuredClone(frame));
  }

  #id(prefix: string): string {
    return `${prefix}_${String(++this.#ids).padStart(4, "0")}`;
  }

  #time(): string {
    return new Date(this.#now()).toISOString();
  }
}

/** Such as "GET /messages" or "POST /uploads/:id/complete". */
export const routeOf = ({ method, path }: Pick<ApiRequest, "method" | "path">) =>
  `${method} ${path
    .split("?")[0]!
    .slice(BASE.length)
    .replace(/^\/(uploads|files)\/[^/]+/, "/$1/:id")}`;

const success = (status: number, payload: Json): ApiAnswer => ({
  status,
  body: { status, success: true, message: "success", payload },
});
const noRoute: ApiAnswer = { status: 404, body: examples("old_api")[NO_ROUTE]! };
const refusal = (name: string): ApiAnswer =>
  name === NO_ROUTE ? noRoute : { status: errors[name]!.status as number, body: errors[name]! };
const pinned = (file: string, name: string): ApiAnswer => {
  const body = examples(file)[name]!;
  return { status: body.status as number, body };
};
const refusalCase = (name: string): ApiAnswer => {
  const { response } = examples<{ response: Json }>("refusal_cases")[name]!;
  return { status: response.status as number, body: response };
};

/** The contract ignores fields that it does not know. The widget must not send any. */
const unknownField = (body: Json): string | null => {
  const known = body.client_upload_id
    ? ["client_upload_id", "filename", "content_type", "size"]
    : ["client_message_id", "type", "reply_to", "context", "verification", body.type];
  // `landing_page_url` is newer than the pinned copy
  const context = [
    "page_url",
    "page_title",
    "landing_page_url",
    "referrer",
    "utm",
    "device_type",
    "language",
    "timezone",
  ];
  const extra = [
    ...Object.keys(body).filter((name) => !known.includes(name)),
    ...Object.keys((body.context ?? {}) as Json).filter((name) => !context.includes(name)),
  ];
  return extra.length ? `unknown fields ${extra.join(", ")}` : null;
};

/** A copy of `value` without some fields. */
export const without = (value: Json, ...names: string[]): Json =>
  Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)));

const titleOf = (interactive: Json, optionId: string): string => {
  const found = JSON.stringify(interactive).match(new RegExp(`"id":"${optionId}","title":"([^"]+)"`));
  return found?.[1] ?? "?";
};
