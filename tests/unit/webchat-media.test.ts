import { describe, expect, it, vi } from "vitest";

import { renderFormatted } from "../../src/webchat/format";
import { locationMap } from "../../src/webchat/location-map";
import { renderInteraction, renderPublicMessage } from "../../src/webchat/messages";
import { classifyFile, MAX_FILE_BYTES } from "../../src/webchat/uploads";

describe("W3 user media and interactions", () => {
  it("renders safe WhatsApp formatting and never executes markup or unsafe links", () => {
    const target = document.createElement("div");
    renderFormatted(
      target,
      "*Hello* <img src=x onerror=alert(1)> javascript:alert(1) https://example.test/path _there_",
    );
    expect(target.querySelector("img")).toBeNull();
    expect(target.querySelector("strong")?.textContent).toBe("Hello");
    expect(target.querySelector("em")?.textContent).toBe("there");
    expect(target.querySelectorAll("a")).toHaveLength(1);
    expect(target.querySelector("a")?.getAttribute("href")).toBe("https://example.test/path");
    expect(target.textContent).toContain("<img");
  });
  it("accepts only approved file formats and size, including empty native MIME", () => {
    expect(classifyFile({ name: "brief.pdf", type: "application/pdf", size: 200 })?.kind).toBe("document");
    expect(classifyFile({ name: "notes.csv", type: "", size: 200 })?.mime).toBe("text/csv");
    expect(classifyFile({ name: "fake.pdf", type: "text/html", size: 200 })).toBeNull();
    expect(classifyFile({ name: "image.svg", type: "image/svg+xml", size: 200 })).toBeNull();
    expect(classifyFile({ name: "image.jpg", type: "image/jpeg", size: MAX_FILE_BYTES + 1 })).toBeNull();
  });
  it("disables a selected prompt and displays a safe selected option", () => {
    const choose = vi.fn(),
      target = document.createElement("div");
    renderInteraction(
      target,
      {
        id: "msg_1",
        type: "interactive",
        sender: "business",
        created_at: "2026-12-29T10:30:00Z",
        interactive: {
          type: "button",
          body: { text: "Pick a plan" },
          action: { buttons: [{ reply: { id: "o1", title: "Basic" } }, { reply: { id: "o2", title: "Pro" } }] },
        },
        interaction: { interaction_id: "ia", state: "selected", selected_option_id: "o2", selected_title: "Pro" },
      },
      choose,
    );
    const buttons = [...target.querySelectorAll("button")];
    expect(buttons.every((b) => b.disabled)).toBe(true);
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("true");
    buttons[1]?.click();
    expect(choose).not.toHaveBeenCalled();
  });
  it("renders only genuine offered calendar dates and submits the original option ID", () => {
    const target = document.createElement("div"),
      choose = vi.fn(async () => true);
    renderInteraction(
      target,
      {
        id: "date",
        sender: "business",
        type: "interactive",
        created_at: "2026-12-29T10:30:00Z",
        interactive: {
          type: "date_picker",
          body: { text: "Choose a date" },
          action: {
            time_zone: "Asia/Kolkata",
            dates: [
              { id: "real", title: "Thursday - 07/01/2027", date: "2027-01-07" },
              { id: "invalid", title: "Impossible", date: "2027-02-31" },
            ],
          },
        },
        interaction: { interaction_id: "int", state: "pending", selected_option_id: null, selected_title: null },
      },
      choose,
    );
    expect(target.querySelectorAll("table")).toHaveLength(1);
    expect(target.textContent).toContain("Asia/Kolkata");
    const buttons = target.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.getAttribute("aria-label")).toBe("Thursday - 07/01/2027");
    buttons[0]?.click();
    expect(choose).toHaveBeenCalledWith({
      type: "interactive",
      reply_to: "date",
      interactive: { type: "date_reply", date_reply: { id: "real" } },
    });
  });
  it("projects a genuine regional coordinate marker without external assets or location sharing", () => {
    const map = locationMap(document, 28.61, 77.23);
    expect(map.querySelector("svg")?.getAttribute("aria-label")).toContain("28.61000, 77.23000");
    const pin = [...map.querySelectorAll("circle")].at(-1);
    expect(Number(pin?.getAttribute("cx"))).toBeCloseTo(257.23);
    expect(Number(pin?.getAttribute("cy"))).toBeCloseTo(61.39);
    expect(map.querySelectorAll("path")).toHaveLength(3);
    expect(map.querySelector("img,iframe,a,script")).toBeNull();
  });
  it("does not fetch private playback bytes until a visitor explicitly requests playback", async () => {
    const { WebchatApi } = await import("../../src/webchat/api");
    const api = new WebchatApi("https://fixture.invalid", "widget");
    const read = vi.spyOn(api, "file").mockResolvedValue(new Blob(["synthetic"], { type: "audio/wav" }));
    const rendered = renderPublicMessage(
      document,
      {
        id: "audio",
        sender: "business",
        type: "audio",
        created_at: "2026-12-29T10:30:00Z",
        audio: { id: "file", content_type: "audio/wav", size: 9, voice: true },
      },
      { api, secret: () => "visitor", send: () => {}, react: false },
    );
    expect(read).not.toHaveBeenCalled();
    expect(rendered.node.querySelector("audio")?.getAttribute("src")).toBeNull();
    rendered.node.querySelector<HTMLButtonElement>("button")?.click();
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith("file", "visitor"));
    rendered.suspend?.();
    expect(rendered.node.querySelector("audio")?.getAttribute("src")).toBeNull();
    rendered.destroy();
  });
});

describe("W3 upload queue", () => {
  it("limits transfers to two and keeps independent accepted files when one is rejected", async () => {
    const { UploadQueue } = await import("../../src/webchat/uploads");
    const { WebchatApi } = await import("../../src/webchat/api");
    let active = 0,
      max = 0;
    const uploadsById = new Map<string, string>();
    const admitted: string[] = [];
    const api = new WebchatApi("https://fixture.invalid", "test");
    vi.spyOn(api, "json").mockImplementation(async (path, method, _secret, body) => {
      if (path === "/uploads" && method === "POST") {
        const b = body as { client_upload_id: string; filename: string };
        uploadsById.set(b.client_upload_id, b.filename);
        return {
          upload_id: b.client_upload_id,
          upload_url: "https://fixture.invalid/upload",
          method: "PUT",
          required_headers: {},
          expires_in: 600,
        } as never;
      }
      if (path.endsWith("/complete")) {
        const id = path.split("/")[2]!;
        return {
          upload_id: id,
          state: uploadsById.get(id) === "bad.pdf" ? "rejected" : "ready",
          media_id: "media_" + id,
        } as never;
      }
      return {} as never;
    });
    const transfer = vi.fn(async (_grant, _file, progress) => {
      active++;
      max = Math.max(max, active);
      progress(50);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      progress(100);
    });
    const queue = new UploadQueue({
      api,
      win: window,
      secret: () => "fixture-secret",
      enabled: () => true,
      context: () => ({}),
      change: () => {},
      transfer,
      send: async (body) => {
        admitted.push(body.client_message_id);
      },
    });
    const files = ["a.pdf", "b.pdf", "bad.pdf", "d.pdf", "e.pdf"].map(
      (name) => new File(["fixture"], name, { type: "application/pdf" }),
    );
    expect(queue.add(files)).toBeNull();
    queue.startAll();
    await vi.waitFor(() => expect(queue.tasks.every((t) => ["done", "failed"].includes(t.state))).toBe(true));
    expect(max).toBe(2);
    expect(admitted).toHaveLength(4);
    expect(queue.tasks.find((t) => t.filename === "bad.pdf")?.terminal).toBe(true);
    expect(new Set(admitted).size).toBe(4);
  });
  it("submits only the explicit voice note, freezes the first caption and body, and releases finished bytes", async () => {
    const { UploadQueue } = await import("../../src/webchat/uploads");
    const { WebchatApi } = await import("../../src/webchat/api");
    const api = new WebchatApi("https://fixture.invalid", "test");
    vi.spyOn(api, "json").mockImplementation(async (path, method, _secret, body) => {
      if (path === "/uploads" && method === "POST")
        return {
          upload_id: (body as { client_upload_id: string }).client_upload_id,
          upload_url: "https://fixture.invalid/upload",
          method: "PUT",
          required_headers: {},
          expires_in: 600,
        } as never;
      if (path.endsWith("/complete"))
        return { upload_id: path.split("/")[2], state: "ready", media_id: "media_" + path.split("/")[2] } as never;
      return {} as never;
    });
    const sent: unknown[] = [];
    let fail = true;
    const queue = new UploadQueue({
      api,
      win: window,
      secret: () => "fixture",
      enabled: () => true,
      context: () => ({}),
      change: () => {},
      transfer: async () => {},
      send: async (body) => {
        sent.push(structuredClone(body));
        if (body.type === "document" && fail) {
          fail = false;
          throw new Error("Lost acknowledgement");
        }
      },
    });
    queue.add([new File(["other"], "other.pdf", { type: "application/pdf" })]);
    const other = queue.tasks[0]!;
    expect(queue.addVoice(new File(["voice"], "voice.webm", { type: "audio/webm" }))).toBeNull();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(other.state).toBe("selected");
    expect(queue.tasks).toEqual([other]);
    other.caption = "Original caption";
    queue.start(other);
    await vi.waitFor(() => expect(other.state).toBe("failed"));
    other.caption = "Changed after lost ack";
    queue.start(other);
    await vi.waitFor(() => expect(other.state).toBe("done"));
    expect(sent[1]).toEqual(sent[2]);
    expect(sent[2]).toMatchObject({ document: { caption: "Original caption" } });
    expect(other.file).toBeUndefined();
    expect(queue.tasks).toHaveLength(0);
    queue.add([new File(["cancel"], "cancel.pdf", { type: "application/pdf" })]);
    const cancelled = queue.tasks[0]!;
    queue.cancel(cancelled);
    expect(cancelled.file).toBeUndefined();
    expect(queue.tasks).toHaveLength(0);
  });
  it("does not expose Visitor authentication in the private file URL", async () => {
    const { WebchatApi } = await import("../../src/webchat/api");
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("fixture", { headers: { "Content-Type": "application/pdf" } }));
    const api = new WebchatApi("https://fixture.invalid", "wc_fixture", request);
    await api.file("opaque/file", "secret-fixture");
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe("https://fixture.invalid/api/v1/webchat/files/opaque%2Ffile");
    expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer secret-fixture");
    expect(options?.credentials).toBe("omit");
  });
});
