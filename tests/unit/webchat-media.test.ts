import { describe, expect, it, vi } from "vitest";

import { renderFormatted } from "../../src/webchat/format";
import { renderInteraction } from "../../src/webchat/messages";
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
    expect(queue.tasks.find((t) => t.file.name === "bad.pdf")?.terminal).toBe(true);
    expect(new Set(admitted).size).toBe(4);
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
