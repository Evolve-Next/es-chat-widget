import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatActions } from "../../../src/webchat/app/panel";
import { mountPanel } from "../../../src/webchat/app/panel";
import { readSettings } from "../../../src/webchat/contract";
import { wireFixtures } from "../../../src/webchat/contract/fixtures";
import type { WebChatSettings } from "../../../src/webchat/settings";

const setup = (wire: unknown = wireFixtures.default, sendText: ChatActions["sendText"] = async () => "refused") => {
  const element = document.createElement("div");
  document.body.append(element);
  const container = document.createElement("div");
  element.attachShadow({ mode: "open" }).append(container);
  const send = vi.fn(sendText);
  const requestClose = vi.fn();
  const panel = mountPanel(
    { container, addStyles: () => {}, settings: wire, requestClose },
    readSettings(wire) as WebChatSettings,
    { sendText: send },
  );
  panel.open();
  const find = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector);
  const type = (text: string) => {
    const field = find<HTMLTextAreaElement>("textarea")!;
    field.value = text;
    field.dispatchEvent(new Event("input"));
    return field;
  };
  const submit = () => find("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  return { container, find, type, submit, send, requestClose, panel };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => (document.body.innerHTML = ""));

describe("mountPanel", () => {
  it("shows business text as text", () => {
    const { container, find } = setup(wireFixtures["html-in-text"]);
    expect(find("#name")!.textContent).toBe("<b>Bold & Co</b>");
    expect(find(".starter")!.textContent).toBe("<i>View</i> pricing");
    expect(container.querySelector("b, i, script, img, .bubble a")).toBeNull();
  });

  it("leaves out what the business has not set", () => {
    const { find } = setup({ ...wireFixtures.minimal, branding: null });
    expect(find(".attribution")).toBeNull();
    expect(find(".privacy")).toBeNull();
    expect(find(".menu")).toBeNull();
    expect(find(".starters")!.hidden).toBe(true);
  });

  it("names the platform or the partner, exactly as the API says", () => {
    expect(setup().find(".attribution")!.textContent).toBe("Powered by EasySocial");
    expect(setup(wireFixtures["white-label"]).find(".attribution")!.textContent).toBe("Powered by MsgMaker");
  });

  it("hands a starter's label over as text and hides the starters once accepted", async () => {
    const { find, send } = setup(undefined, async () => "accepted");
    find(".starter")!.click();
    await settle();
    expect(send).toHaveBeenCalledExactlyOnceWith("View pricing");
    expect(find(".starters")!.hidden).toBe(true);
    expect(find(".unavailable")).toBeNull();
  });

  it("clears the field only when the text was accepted", async () => {
    const { type, submit, send } = setup(undefined, async () => "accepted");
    const field = type("  Hello ");
    submit();
    await settle();
    expect(send).toHaveBeenCalledWith("Hello");
    expect(field.value).toBe("");
  });

  it.each([
    ["refused", async () => "refused" as const],
    ["failed", () => Promise.reject(new Error("boom"))],
  ])("keeps the draft, the starters, and says so when a text is %s", async (_, sendText) => {
    const { find, type, submit } = setup(undefined, sendText);
    const field = type("Hello");
    submit();
    await settle();
    expect(field.value).toBe("Hello");
    expect(find(".starters")!.hidden).toBe(false);
    const log = find('[role="log"]')!;
    expect(log.textContent).toContain("We're currently unavailable.");
    expect(log.querySelector("a")!.href).toBe("https://wa.me/919876543210");
    expect(log.textContent).not.toContain("Hello");
  });

  it("has no WhatsApp action when the business has it off", async () => {
    const { find, type, submit } = setup(wireFixtures.minimal);
    type("Hello");
    submit();
    await settle();
    expect(find(".unavailable a")).toBeNull();
  });

  it("does not send blank text, or the same text twice while the first is on its way", async () => {
    let answer: (result: "accepted") => void = () => {};
    const { type, submit, send, find } = setup(undefined, () => new Promise((resolve) => (answer = resolve)));
    type("   ");
    submit();
    expect(send).not.toHaveBeenCalled();
    const field = type("Hello");
    submit();
    submit();
    find(".starter")!.click();
    expect(send).toHaveBeenCalledTimes(1);
    type("Hello and more");
    answer("accepted");
    await settle();
    expect(field.value).toBe("Hello and more");
  });
});
