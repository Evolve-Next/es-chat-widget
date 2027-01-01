// @vitest-environment node
import { describe, expect, it } from "vitest";

import grants from "../../../../contract/webchat/v1/fixtures/visitor/upload.grants.json";
import { filesApi } from "../../../../src/webchat/contract/files-api";
import { FakeClock } from "../../../webchat/world";

const SECRET = "s".repeat(43);
const FILE = { clientUploadId: "upl_82ab", name: "invoice.pdf", type: "application/pdf", size: 245_760 };

const api = (body: object, calls: [string, RequestInit][] = [], apiBase = "https://api.easysocial.in/") =>
  filesApi({
    apiBase,
    widgetKey: "wc_1",
    clock: new FakeClock(),
    fetch: async (input, init) => {
      calls.push([String(input), init!]);
      return Response.json(body, { status: 201 });
    },
  });
const granted = (change: object) => ({
  ...grants.decision_example,
  payload: { ...grants.decision_example.payload, ...change },
});

describe("the calls about files", () => {
  it("carry no cookies and are never cached, and the secret is only in its header", async () => {
    const calls: [string, RequestInit][] = [];
    const files = api({}, calls);
    await files.reserve(SECRET, FILE);
    await files.complete(SECRET, "upload_1");
    await files.progress(SECRET, "upload_1");
    await files.cancel(SECRET, "upload_1", true);
    await files.file(SECRET, "media_1", new AbortController().signal);
    expect(calls.map(([url, { method, keepalive }]) => `${method} ${url} ${keepalive ?? false}`)).toEqual([
      "POST https://api.easysocial.in/api/v1/webchat/uploads false",
      "POST https://api.easysocial.in/api/v1/webchat/uploads/upload_1/complete false",
      "GET https://api.easysocial.in/api/v1/webchat/uploads/upload_1 false",
      "DELETE https://api.easysocial.in/api/v1/webchat/uploads/upload_1 true",
      "GET https://api.easysocial.in/api/v1/webchat/files/media_1 false",
    ]);
    for (const [, init] of calls) {
      expect(init).toMatchObject({ credentials: "omit", cache: "no-store", referrerPolicy: "strict-origin" });
      expect(init.headers).toMatchObject({ Authorization: `Bearer ${SECRET}`, "X-Widget-Key": "wc_1" });
      expect(String(init.body)).not.toContain(SECRET);
    }
  });
});

describe("a grant", () => {
  it("is read as the contract has it", async () => {
    const { payload } = grants.decision_example;
    expect(await api(grants.decision_example).reserve(SECRET, FILE)).toEqual({
      ok: true,
      value: {
        uploadId: payload.upload_id,
        url: payload.upload_url,
        headers: payload.required_headers,
        lifetimeMs: 600_000,
      },
    });
  });

  it.each([
    { upload_url: "http://storage.example.com/temporary-upload" },
    { upload_url: "javascript:alert(1)" },
    { upload_url: "/upload" },
    { upload_url: null },
    { method: "POST" },
    { upload_id: null },
  ])("%j is none: no file goes there", async (change) => {
    expect(await api(granted(change)).reserve(SECRET, FILE)).toMatchObject({ ok: false, code: "NETWORK" });
  });

  const DEVELOPMENT = "http://127.0.0.1:4000";
  it("of an API in development may lead to that API over http", async () => {
    const upload_url = `${DEVELOPMENT}/files/temporary-upload?signature=1`;
    expect(await api(granted({ upload_url }), [], DEVELOPMENT).reserve(SECRET, FILE)).toMatchObject({
      ok: true,
      value: { url: upload_url },
    });
  });

  it.each([
    ["https://api.easysocial.in", "http://api.easysocial.in/upload"],
    ["https://api.easysocial.in", `${DEVELOPMENT}/upload`],
    [DEVELOPMENT, "http://storage.example.com/upload"],
    [DEVELOPMENT, "http://localhost:4000/upload"],
    [DEVELOPMENT, "http://127.0.0.1:4001/upload"],
    [DEVELOPMENT, "http://127.0.0.1/upload"],
    [DEVELOPMENT, "http://127.0.0.1:4000@storage.example.com/upload"],
    [DEVELOPMENT, "javascript:alert(1)"],
    [DEVELOPMENT, "blob:http://127.0.0.1:4000/upload"],
    [DEVELOPMENT, "/upload"],
    [DEVELOPMENT, "//127.0.0.1:4000/upload"],
    [DEVELOPMENT, "http://"],
  ])("of the API %s does not lead to %s", async (base, upload_url) => {
    expect(await api(granted({ upload_url }), [], base).reserve(SECRET, FILE)).toMatchObject({
      ok: false,
      code: "NETWORK",
    });
  });
});
