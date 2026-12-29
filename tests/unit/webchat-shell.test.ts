import { afterEach, describe, expect, it, vi } from "vitest";

import type { Settings } from "../../src/webchat/contract";
import { startWidget } from "../../src/webchat/shell";

const settings: Settings = {
  enabled: true,
  appearance: { name: "Acme Support", avatar_url: null, primary_color: "#2563EB", position: "right" },
  welcome: { message: "Hello <script>never run</script>", starters: ["Sales", "Support", "Pricing", "Demo"] },
  features: { file_uploads: false, voice_notes: false, location: false },
  whatsapp: { enabled: true, url: "https://wa.me/919876543210" },
  branding: { name: "EasySocial" },
  privacy_url: "https://example.test/privacy",
  unavailable_message: "Offline",
};
const load = () => Promise.resolve(settings);
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("Web chat isolated shell", () => {
  it("starts only when enabled and does not load the panel or persist anything before open", async () => {
    const panel = vi.fn(async () => ({ mountPanel: vi.fn() }));
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const widget = await startWidget({ document, loadSettings: load, loadPanel: panel });
    expect(widget?.root).toBeTruthy();
    expect(widget?.root.querySelector("button")?.textContent).toContain("Chat");
    expect(panel).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    widget?.open();
    await Promise.resolve();
    await Promise.resolve();
    expect(panel).toHaveBeenCalledTimes(1);
    expect(storage).not.toHaveBeenCalled();
    widget?.destroy();
  });
  it("remains hidden for disabled, unauthorized or failed settings", async () => {
    const panel = vi.fn();
    expect(
      await startWidget({ document, loadSettings: async () => ({ ...settings, enabled: false }), loadPanel: panel }),
    ).toBeNull();
    expect(
      await startWidget({
        document,
        loadSettings: async () => {
          throw new Error("offline");
        },
        loadPanel: panel,
      }),
    ).toBeNull();
    expect(document.body.children).toHaveLength(0);
    expect(panel).not.toHaveBeenCalled();
  });
});
