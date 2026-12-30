import { afterEach, describe, expect, it, vi } from "vitest";

import { mount } from "../../../src/core/mount";
import { fixtures } from "../../../src/dev/fixtures";
import { readPlacement } from "../../../src/webchat/loader/placement";

/** happy-dom does no layout: give the WhatsApp widget the sizes it has in a browser. */
const layout = (width = 1280, height = 800) => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(width);
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(height);
  const size = (element: HTMLElement, sizes: [number, number, number]) =>
    element.classList.contains("es-chat-container")
      ? sizes[0]
      : element.classList.contains("es-chat-iconButton")
        ? sizes[1]
        : element.style.display === "flex"
          ? sizes[2]
          : 0;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return size(this, [Math.min(370, width - 40), 60, 250]);
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return size(this, [0, 60, 58]);
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ bottom: height - 20 } as DOMRect);
};

const whatsapp = (side: "left" | "right", inline = false) =>
  mount(document.body, { ...fixtures.default, orientation: side }, { nudge: {}, inline });

const showNudge = () => {
  const nudge = document.querySelector<HTMLElement>(".es-notification-bubble")!;
  nudge.style.display = "flex";
  nudge.style.bottom = "100px";
};

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("readPlacement", () => {
  it("stays in the corner when it has the corner to itself", () => {
    layout();
    expect(readPlacement("right", false)).toEqual({ raise: 0, blocked: false });
    whatsapp("left");
    expect(readPlacement("right", false)).toEqual({ raise: 0, blocked: false });
  });

  it("moves above the WhatsApp launcher, and above its nudge while that shows", () => {
    layout();
    whatsapp("right");
    expect(readPlacement("right", false).raise).toBe(76);
    showNudge();
    expect(readPlacement("right", false).raise).toBe(154);
  });

  it("steps aside while the WhatsApp chat box is open in its space", () => {
    layout();
    whatsapp("right").open();
    expect(readPlacement("right", false).blocked).toBe(true);
    expect(readPlacement("left", false).blocked).toBe(false);
  });

  it("knows that opposite corners meet on a narrow screen", () => {
    layout(390);
    const widget = whatsapp("left");
    expect(readPlacement("right", false)).toEqual({ raise: 0, blocked: false });
    widget.open();
    expect(readPlacement("right", false).blocked).toBe(true);
  });

  it("ignores a WhatsApp widget that is part of the page's own layout", () => {
    layout();
    whatsapp("right", true).open();
    expect(readPlacement("right", false)).toEqual({ raise: 0, blocked: false });
  });
});
