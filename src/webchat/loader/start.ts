import { h, icon } from "../../core/dom";
import type { WebChatApp, WebChatPanel } from "../app-interface";
import { paint } from "../colour";
import { readSettings } from "../contract";
import { CHAT_PATH } from "../icons";
import { DEFAULT_SETTINGS } from "../settings";
import { LOADER_TEXT } from "../strings";
import { createHost, guardKeys } from "./host";
import styles from "./loader.scss?inline";
import { keepOnPage } from "./page";
import { readPlacement, watchPlacement } from "./placement";
import type { SettingsSource } from "./settings-source";
import { loadWithRetry } from "./settings-source";

export interface StartOptions {
  widgetKey: string;
  source: SettingsSource;
  /** Loads `app.js`. Called when the Visitor first opens the chat, and again if that failed. */
  loadApp: (attempt: number) => Promise<WebChatApp>;
}

const log = (message: string) => console.info(`[Web chat] ${message}`);

/**
 * Waits until the page is parsed, not for its deferred scripts: React refuses a page with a foreign element between its
 * own, but not after them.
 */
const whenBodyReady = (doc: Document) =>
  doc.readyState !== "loading"
    ? Promise.resolve()
    : new Promise<void>((resolve) => doc.addEventListener("readystatechange", () => resolve(), { once: true }));

/** Whether the Visitor is still where they opened the chat, and not in another field of the page or the chat. */
const hasFreeFocus = (host: HTMLElement, launcher: HTMLElement) => {
  const active = document.activeElement;
  if (active === host) return host.shadowRoot?.activeElement === launcher;
  return !active || active === document.body || active === document.documentElement;
};

/**
 * Loads the public settings and, if Web chat is enabled, draws the launcher. Otherwise the page stays as it is.
 *
 * @returns the element added to the page, or null when Web chat stays hidden (the reason is logged)
 */
export const startWebChat = async ({ widgetKey, source, loadApp }: StartOptions): Promise<HTMLElement | null> => {
  let payload: unknown;
  try {
    payload = await loadWithRetry(source, widgetKey);
  } catch (error) {
    log(`Hidden: settings could not be loaded (${error instanceof Error ? error.message : "unknown"}).`);
    return null;
  }
  const settings = readSettings(payload);
  if (!settings) {
    log("Hidden: not enabled.");
    return null;
  }
  await whenBodyReady(document);

  const colours = paint(settings.primaryColor, DEFAULT_SETTINGS.primaryColor);
  const launcher = h(
    "button",
    {
      className: "launcher",
      attrs: {
        type: "button",
        "aria-label": LOADER_TEXT.launcher(settings.name),
        "aria-haspopup": "dialog",
        "aria-expanded": "false",
      },
      style: { backgroundColor: colours.background, color: colours.text },
    },
    [icon(CHAT_PATH, "0 0 24 24", "currentColor"), h("span", { className: "spinner" })],
  );
  // In the page before it has text, so that screen readers announce the text
  const notice = h("p", { className: "notice", attrs: { role: "status" } });
  const container = h("div", { attrs: { "data-side": settings.side } });
  const frame = h(
    "div",
    { className: "frame", attrs: { lang: "en", role: "region", "aria-label": LOADER_TEXT.region } },
    [container, notice, launcher],
  );
  frame.dataset.side = settings.side;
  const host = createHost(frame);
  host.addStyles(styles);

  let panel: WebChatPanel | null = null;
  let isOpen = false;
  let isLoading = false;
  let attempts = 0;

  const readDirection = () => (frame.dir = getComputedStyle(document.body).direction);

  const place = () => {
    const { raise, blocked } = readPlacement(settings.side, isOpen);
    if (blocked && isOpen) return hide();
    frame.style.setProperty("--raise", `${raise}px`);
    frame.classList.toggle("blocked", blocked);
  };

  const hide = () => {
    isOpen = false;
    panel?.hide();
    launcher.hidden = false;
    launcher.setAttribute("aria-expanded", "false");
    place();
  };

  const show = (app: WebChatPanel) => {
    const takeFocus = hasFreeFocus(host.element, launcher);
    isOpen = true;
    launcher.hidden = true;
    launcher.setAttribute("aria-expanded", "true");
    // Read each time: some sites switch language, and direction, without a page load
    readDirection();
    place();
    if (isOpen) app.open(takeFocus);
  };

  const mountApp = async () => {
    const app = await loadApp(attempts++);
    return app.mountV1({
      container,
      addStyles: host.addStyles,
      settings: payload,
      requestClose() {
        hide();
        launcher.focus();
      },
    });
  };

  launcher.addEventListener("click", async () => {
    if (isLoading) return;
    if (!panel) {
      isLoading = true;
      launcher.classList.add("loading");
      // Heard, not seen: the launcher itself shows that it is busy
      notice.classList.add("heard");
      notice.textContent = LOADER_TEXT.loading;
      try {
        panel = await mountApp();
        notice.textContent = "";
      } catch {
        notice.classList.remove("heard");
        notice.textContent = LOADER_TEXT.loadFailed;
        log("The chat could not be loaded.");
        return;
      } finally {
        isLoading = false;
        launcher.classList.remove("loading");
      }
    }
    // The WhatsApp chat box may have opened while app.js was loading
    if (!frame.classList.contains("blocked")) show(panel);
  });

  guardKeys(container, (event) => panel?.handleKey(event));
  keepOnPage(host.element, readDirection, () => log("Hidden: the page keeps removing the chat."));
  watchPlacement(place);
  place();
  return host.element;
};
