import { afterEach, describe, expect, it, vi } from "vitest";

import type { Settings } from "../../src/webchat/contract";
import { accentColor, contrast } from "../../src/webchat/dom";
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
  it("uses readable foreground for mid, white and light merchant colours", () => {
    expect(contrast("#777777")).toBe("#000000");
    expect(accentColor("#ffffff")).toBe("#000000");
    expect(accentColor("#f4f4f4")).toBe("#000000");
    expect(accentColor("#2563eb")).toBe("#2563eb");
  });
  it("applies merchant bubble colours with readable text", async () => {
    const widget = await startWidget({
      document,
      loadSettings: async () => ({
        ...settings,
        appearance: { ...settings.appearance, business_bubble_color: "#777777" },
      }),
      loadPanel: vi.fn(),
    });
    const host = widget?.root.host as HTMLElement;
    expect(host.style.getPropertyValue("--wc-business-bubble")).toBe("#777777");
    expect(host.style.getPropertyValue("--wc-business-contrast")).toBe("#000000");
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
    expect(
      await startWidget({ document, loadSettings: async () => null as unknown as Settings, loadPanel: panel }),
    ).toBeNull();
    expect(document.body.children).toHaveLength(0);
    expect(panel).not.toHaveBeenCalled();
  });
});
