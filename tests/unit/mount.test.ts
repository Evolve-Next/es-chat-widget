import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WidgetHandle } from "../../src/core/mount";
import { LAUNCH_DELAY_MS, mount } from "../../src/core/mount";
import { fixtures } from "../../src/dev/fixtures";

const q = <T extends Element = HTMLElement>(root: ParentNode, selector: string) => {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
};

describe("mount", () => {
  let handle: WidgetHandle | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    handle?.destroy();
    handle = undefined;
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("renders the legacy .es-* structure with config text and colours", () => {
    handle = mount(document.body, fixtures.default, { now: () => new Date(2026, 10, 29, 9, 5) });
    const { root } = handle;

    expect(root.className).toBe("es-chat-container es-right");
    expect([...root.children].map((c) => c.className)).toEqual(["es-chat-box", "es-chat-iconButton"]);
    expect(q(root, ".es-name").textContent).toBe("EasySocial");
    expect(q(root, ".es-desc").textContent).toBe("online");
    expect(q(root, ".es-header").style.backgroundColor).not.toBe("");
    expect(q<HTMLAnchorElement>(root, ".es-start-button").href).toBe(fixtures.default.buttonLink);
    expect(q(root, ".es-start-button .label").textContent).toBe("Start Chat");
    expect(q(root, ".es-powered-by").textContent).toBe("POWERED BY EASYSOCIAL.IO");
  });

  it("puts left-oriented widgets on the left", () => {
    handle = mount(document.body, fixtures.left);
    expect(handle.root.classList.contains("es-left")).toBe(true);
  });

  it("renders business text as text, never HTML, and keeps line breaks", () => {
    handle = mount(document.body, fixtures["html-in-text"]);
    const message = q(handle.root, ".es-message");

    expect(q(handle.root, ".es-name").textContent).toBe("<b>Bold & Co</b>");
    expect(handle.root.querySelector(".es-name b")).toBeNull();
    expect(message.querySelector("img")).toBeNull();
    expect(message.querySelectorAll("br")).toHaveLength(1);
    expect(message.textContent).toBe('<img src=x onerror="alert(1)">Shown as text, not HTML');
  });

  it("omits the logo when there is none and drops a broken one", () => {
    handle = mount(document.body, fixtures["no-logo"]);
    expect(handle.root.querySelector(".es-avatar img")).toBeNull();
    handle.destroy();

    handle = mount(document.body, fixtures["broken-logo"]);
    const img = q(handle.root, ".es-avatar img");
    img.dispatchEvent(new Event("error"));
    expect(handle.root.querySelector(".es-avatar img")).toBeNull();
  });

  it("opens after the press delay and stamps the bubble time", () => {
    handle = mount(document.body, fixtures.default, { now: () => new Date(2026, 10, 29, 9, 5) });
    const launcher = q<HTMLButtonElement>(handle.root, ".es-chat-iconButton");

    launcher.click();
    expect(handle.isOpen).toBe(false);
    vi.advanceTimersByTime(LAUNCH_DELAY_MS);

    expect(handle.isOpen).toBe(true);
    expect(q(handle.root, ".es-chat-box").classList.contains("es-show")).toBe(true);
    expect(launcher.classList.contains("es-clicked")).toBe(true);
    expect(launcher.getAttribute("aria-expanded")).toBe("true");
    expect(q(handle.root, ".es-time").textContent).toMatch(/9:05/);
    vi.runOnlyPendingTimers();
    expect(q(handle.root, ".es-chat-cloud").classList.contains("es-show")).toBe(true);
  });

  it("closes from the dismiss button, Escape, and the WhatsApp button", () => {
    handle = mount(document.body, fixtures.default, { open: true });
    q<HTMLButtonElement>(handle.root, ".es-chat-dismiss").click();
    expect(handle.isOpen).toBe(false);

    handle.open();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(handle.isOpen).toBe(false);
    expect(document.activeElement).toBe(q(handle.root, ".es-chat-iconButton"));

    handle.open();
    q<HTMLAnchorElement>(handle.root, ".es-start-button").dispatchEvent(new MouseEvent("click", { cancelable: true }));
    expect(handle.isOpen).toBe(false);
  });

  it.each(["https://api.whatsapp.com/send?phone=917229970970", "HTTPS://wa.me/917229970970"])(
    "links the WhatsApp and powered-by buttons to %j",
    (buttonLink) => {
      handle = mount(document.body, { ...fixtures.default, buttonLink });
      const startButton = q(handle.root, ".es-start-button");

      expect(startButton.getAttribute("href")).toBe(buttonLink);
      expect(startButton.hasAttribute("role")).toBe(false);
      expect(startButton.hasAttribute("tabindex")).toBe(false);
      expect(q(handle.root, ".es-powered-by a").getAttribute("href")).toBe(buttonLink);
    },
  );

  it.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,hi",
    "http://wa.me/917229970970",
    "//wa.me/917229970970",
    "/send",
    "not a link",
    "",
  ])("leaves out the href for %j and the button still closes the chat", (buttonLink) => {
    handle = mount(document.body, { ...fixtures.default, buttonLink }, { open: true });
    const startButton = q<HTMLAnchorElement>(handle.root, ".es-start-button");

    expect(startButton.hasAttribute("href")).toBe(false);
    expect(q(handle.root, ".es-powered-by a").hasAttribute("href")).toBe(false);
    expect(q(handle.root, ".es-start-button .label").textContent).toBe("Start Chat");
    expect(q(handle.root, ".es-powered-by").textContent).toBe("POWERED BY EASYSOCIAL.IO");

    startButton.click();
    expect(handle.isOpen).toBe(false);
  });

  it("keeps a button without a link reachable by keyboard", () => {
    handle = mount(document.body, { ...fixtures.default, buttonLink: "" }, { open: true });
    const startButton = q<HTMLAnchorElement>(handle.root, ".es-start-button");

    expect(startButton.getAttribute("role")).toBe("button");
    expect(startButton.getAttribute("tabindex")).toBe("0");
    startButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    expect(handle.isOpen).toBe(false);
  });

  it("shows no nudge by default", () => {
    handle = mount(document.body, fixtures.default);
    vi.advanceTimersByTime(60_000);
    expect(handle.root.querySelector(".es-notification-bubble")).toBeNull();
  });

  it("shows the nudge after its delay unless the visitor already opened the chat", () => {
    handle = mount(document.body, fixtures.default, { nudge: { delayMs: 1000, text: "Need help?" } });
    const bubble = q(handle.root, ".es-notification-bubble");
    expect(bubble.textContent).toContain("Need help?");
    expect(bubble.style.display).toBe("");

    vi.advanceTimersByTime(1000);
    expect(bubble.style.display).toBe("flex");
    handle.destroy();

    handle = mount(document.body, fixtures.default, { nudge: { delayMs: 1000 } });
    q<HTMLButtonElement>(handle.root, ".es-chat-iconButton").click();
    vi.advanceTimersByTime(1000);
    expect(q(handle.root, ".es-notification-bubble").style.display).not.toBe("flex");
  });

  it("clicking the nudge opens the chat; its close button only dismisses", () => {
    handle = mount(document.body, fixtures.default, { nudge: { delayMs: 0 } });
    q<HTMLButtonElement>(handle.root, ".es-notification-bubble .es-close").click();
    vi.advanceTimersByTime(LAUNCH_DELAY_MS);
    expect(handle.isOpen).toBe(false);

    q(handle.root, ".es-notification-bubble").click();
    vi.advanceTimersByTime(LAUNCH_DELAY_MS);
    expect(handle.isOpen).toBe(true);
  });

  it("destroy removes the DOM, timers and key listener", () => {
    handle = mount(document.body, fixtures.default, { nudge: { delayMs: 1000 } });
    const { root } = handle;
    handle.destroy();
    handle.destroy();

    expect(document.body.contains(root)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    handle.open();
    expect(handle.isOpen).toBe(false);
  });

  it("inline mode marks the container for in-element positioning", () => {
    handle = mount(document.body, fixtures.default, { inline: true });
    expect(handle.root.classList.contains("es-inline")).toBe(true);
  });
});
