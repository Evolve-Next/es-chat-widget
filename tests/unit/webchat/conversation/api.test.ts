// @vitest-environment happy-dom
/** A website can talk to two APIs, such as one in development. A conversation belongs to the one that holds it. */
import { describe, expect, it } from "vitest";

import type { Ports } from "../../../../src/webchat/conversation";
import { createConversation, hasStoredChat } from "../../../../src/webchat/conversation";
import { storagePrefix } from "../../../../src/webchat/conversation/store";

const REAL = "https://api.easysocial.in";
const OTHER = "https://api.example.com";
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** One website: its storage, and a record of where each secret goes. */
const website = () => {
  const storage = new Map<string, string>();
  const heard: { to: string; request: string; authorization: string | undefined; policy?: string }[] = [];
  const page = (apiBase: string, widgetKey: string, scope: string | null) => {
    const ports: Ports = {
      clock: {
        now: Date.now,
        after: (ms, run) => {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
      },
      random: () => 0,
      randomBytes: (count) => crypto.getRandomValues(new Uint8Array(count)),
      storage: {
        get: (key) => storage.get(key) ?? null,
        set: (key, value) => void storage.set(key, value),
        remove: (key) => void storage.delete(key),
        keys: () => [...storage.keys()],
        onChange: () => () => {},
      },
      exclusive: async (_name, task) => task(),
      page: {
        state: () => ({ visible: true, online: true }),
        onChange: () => () => {},
        onLeave: () => () => {},
        firstContact: () => ({}),
        current: () => ({}),
      },
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const headers = init?.headers as Record<string, string>;
        heard.push({
          to: url.origin,
          request: `${init?.method} ${url.pathname}`,
          authorization: headers.Authorization,
          policy: init?.referrerPolicy,
        });
        if (!site.isUp) throw new TypeError("no connection");
        const payload =
          init?.method === "POST"
            ? { message_id: "msg_1", client_message_id: "x", accepted_at: "2026-12-29T10:30:00Z" }
            : { can_start: true, can_send: true, unread_count: 0, event_cursor: "c", event_sequence: 0, messages: [] };
        return new Response(JSON.stringify({ status: 200, success: true, message: "success", payload }));
      },
      openSocket: (secret) => {
        heard.push({ to: new URL(apiBase).origin, request: "socket", authorization: secret });
        return { send: () => {}, close: () => {} };
      },
      challenge: () => Promise.reject(new Error("none")),
    };
    return createConversation({ apiBase, widgetKey, scope, ports });
  };
  const site = { page, heard, storage, isUp: true };
  return site;
};

const secretsAt = (heard: ReturnType<typeof website>["heard"], origin: string) =>
  heard.filter(({ to, authorization }) => to === origin && authorization);

describe("a secret goes only to the API that it was made for", () => {
  it.each([
    ["the same key and scope, before anybody clicks", "wc_a", "scope_a", false],
    ["another key and no scope, the chat is opened", "wc_other", null, true],
  ])("%s", async (_name, key, scope, opens) => {
    const site = website();
    const first = site.page(REAL, "wc_a", "scope_a");
    first.send("Hello");
    await wait();
    expect(first.secret()).toBeTruthy();
    first.destroy();
    // The next page view, more than 30 seconds later: a returning Visitor's unread count is asked for by itself
    for (const name of site.storage.keys()) if (name.startsWith("es-webchat:seen:")) site.storage.delete(name);
    const second = site.page(OTHER, key, scope);
    if (opens) second.open();
    await wait();
    second.destroy();
    expect(secretsAt(site.heard, OTHER)).toEqual([]);
  });

  it("nor does the secret of a reset that is not finished", async () => {
    const site = website();
    const first = site.page(REAL, "wc_a", "scope_a");
    first.send("Hello");
    await wait();
    site.isUp = false;
    first.reset();
    await wait();
    first.destroy();
    site.isUp = true;
    const other = site.page(OTHER, "wc_a", "scope_a");
    await wait();
    other.destroy();
    expect(secretsAt(site.heard, OTHER)).toEqual([]);
    // It is not forgotten either
    const again = site.page(REAL, "wc_a", "scope_a");
    await wait();
    again.destroy();
    expect(site.heard.at(-1)).toMatchObject({ to: REAL, request: "DELETE /api/v1/webchat/conversation" });
  });
});

it("no request tells the API more of the page than its origin, whatever the policy of the website is", async () => {
  const site = website();
  const chat = site.page(REAL, "wc_a", "scope_a");
  chat.open();
  chat.send("Hello");
  await wait();
  chat.destroy();
  const requests = site.heard.filter(({ request }) => request !== "socket");
  expect(requests.length).toBeGreaterThan(3);
  expect(new Set(requests.map(({ policy }) => policy))).toEqual(new Set(["strict-origin"]));
});

it("a Visitor who comes back is known only to the API that they wrote to", async () => {
  const site = website();
  const chat = site.page(REAL, "wc_a", "scope_a");
  chat.send("Hello");
  await wait();
  chat.destroy();
  const storage = { ...Object.fromEntries(site.storage), getItem: (key: string) => site.storage.get(key) ?? null };
  const keys = storage as unknown as Storage;
  expect(hasStoredChat(keys, `${REAL}/`)).toBe(true);
  expect(hasStoredChat(keys, "HTTPS://API.easysocial.in:443")).toBe(true);
  for (const api of [OTHER, `${REAL}:8443`, REAL.replace("https", "http"), "nowhere"]) {
    expect(hasStoredChat(keys, api)).toBe(false);
  }
});

describe("what goes on in this browser", () => {
  const isOngoing = (name: string, value: unknown, api = REAL) => {
    const key = `${storagePrefix(api)}${name}`;
    const text = JSON.stringify(value);
    return hasStoredChat({ [key]: text, getItem: () => text } as unknown as Storage, REAL, true);
  };
  const send = { submission: { type: "text", text: { body: "Hello" } }, failure: null, resumes: false };

  it.each([
    ["an accepted conversation", "id:biz_1", { id: "a", accepted: true }, true],
    ["one that the API never accepted", "id:biz_1", { id: "a", accepted: false }, false],
    ["a reset that is not finished", "revoke:wc_1:biz_1:a", "secret", true],
    ["a text on its way", "out:first:cmsg_1", send, true],
    ["a text that nobody answered", "out:a:cmsg_1", { ...send, failure: "NETWORK", resumes: true }, true],
    ["a refused text", "out:a:cmsg_1", { ...send, failure: "CHAT_UNAVAILABLE" }, false],
    [
      "a refused text with the words of an open one",
      "out:a:cmsg_1",
      { ...send, submission: { type: "text", text: { body: '"failure":null' } }, failure: "CHAT_UNAVAILABLE" },
      false,
    ],
    ["the read state", "seen:a", { unread: 1 }, false],
  ])("%s", (_, name, value, expected) => {
    expect(isOngoing(name, value)).toBe(expected);
    expect(isOngoing(name, value, OTHER)).toBe(false);
  });
});
