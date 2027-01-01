import { h, icon } from "../../core/dom";
import type { WebChatApp, WebChatPanel } from "../app-interface";
import { paint } from "../colour";
import { readLauncher } from "../contract";
import { hasStoredChat } from "../conversation/store";
import { DEFAULT_LAUNCHER } from "../settings";
import { LOADER_TEXT } from "../strings";
import { followFocus, noteFocus } from "./focus";
import { addStyles, createHost, guardKeys } from "./host";
import styles from "./loader.scss?inline";
import { keepOnPage } from "./page";
import type { SettingsSource } from "./settings-source";
import { loadWithRetry } from "./settings-source";

export interface StartOptions {
  widgetKey: string;
  apiBase: string;
  source: SettingsSource;
  /**
   * Loads `app.js`. Called when the Visitor first opens the chat, or at once for a Visitor who has one already, and again
   * if that failed.
   */
  loadApp: (attempt: number) => Promise<WebChatApp>;
}

/** Only looks: the loader never writes. */
const isReturning = (apiBase: string) => {
  try {
    return hasStoredChat(Object.keys(localStorage), apiBase);
  } catch {
    // The browser gives no access, so nothing can be there
    return false;
  }
};

const MARK_PATH =
  "M12 3.5c5 0 9 3.5 9 8s-4 8-9 8c-1 0-2-.15-2.9-.42L4.5 21l.95-3.85C3.9 15.7 3 13.7 3 11.5c0-4.5 4-8 9-8Z";
/** Pixels of page scrolling after which the tab shortens to the mark. */
const SHORTEN_AT = 160;
const WHATSAPP = ".es-chat-container:not(.es-inline)";
const WHATSAPP_BUTTON = `${WHATSAPP} .es-chat-iconButton`;
const HIDE_WHATSAPP = `${WHATSAPP_BUTTON},${WHATSAPP} .es-notification-bubble{display:none!important}`;

const log = (message: string) => console.info(`[Web chat] ${message}`);

/**
 * Waits until the page is parsed, not for its deferred scripts: React refuses a page with a foreign element between its
 * own, but not after them.
 */
const whenBodyReady = (doc: Document) =>
  doc.readyState !== "loading"
    ? Promise.resolve()
    : new Promise<void>((resolve) => doc.addEventListener("readystatechange", () => resolve(), { once: true }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const findWhatsappButton = () => document.querySelector<HTMLElement>(WHATSAPP_BUTTON);
const isWhatsappFocused = () => Boolean(document.activeElement?.matches(WHATSAPP_BUTTON));

/** Waits until an open WhatsApp chat box has closed or left the page, so Web chat never covers it. */
const whenWhatsappClosed = async () => {
  // Perhaps it was tapped just now: its box opens a moment later
  if (isWhatsappFocused()) await sleep(500);
  while (document.querySelector(`${WHATSAPP} .es-chat-box.es-show`)) await sleep(500);
};

/**
 * Loads the public settings and, if Web chat is enabled, draws the launcher. Otherwise the page stays as it is.
 *
 * @returns the element added to the page, or null when Web chat stays hidden (the reason is logged)
 */
export const startWebChat = async ({
  widgetKey,
  apiBase,
  source,
  loadApp,
}: StartOptions): Promise<HTMLElement | null> => {
  let payload: unknown;
  try {
    payload = await loadWithRetry(source, widgetKey);
  } catch (error) {
    log(`Hidden: settings could not be loaded (${error instanceof Error ? error.message : "unknown"}).`);
    return null;
  }
  const settings = readLauncher(payload);
  if (!settings) {
    log("Hidden: not enabled.");
    return null;
  }
  await whenBodyReady(document);
  await whenWhatsappClosed();

  const colours = paint(settings.primaryColor, DEFAULT_LAUNCHER.primaryColor);
  const label = h("span", { className: "label", attrs: { "aria-hidden": "true" } }, [
    h("span", { text: LOADER_TEXT.button }),
  ]);
  // What it says is in the launcher's name
  const badge = h("span", { className: "badge" });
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
    [label, icon(MARK_PATH, "0 0 24 24", "currentColor"), h("span", { className: "spinner" }), badge],
  );
  // In the page before it has text, so that screen readers announce the text
  const notice = h("p", { className: "notice", attrs: { role: "status" } });
  const container = h("div", { attrs: { "data-side": settings.side } });
  const frame = h(
    "div",
    {
      className: "frame",
      attrs: { lang: "en", role: "region", "aria-label": LOADER_TEXT.region, "data-side": settings.side },
    },
    [container, notice, launcher],
  );
  const host = createHost(frame);
  host.addStyles(styles);

  let panel: WebChatPanel | null = null;
  let loading: Promise<WebChatPanel> | null = null;
  let isOpen = false;
  /** The Visitor waits for `app.js`. */
  let isWaiting = false;
  let unread: number | null = null;
  let attempts = 0;
  /** The page does not want the chat. */
  let isGone = false;

  const readDirection = () => (frame.dir = getComputedStyle(document.body).direction);

  const hide = () => {
    isOpen = false;
    panel?.hide();
    launcher.hidden = false;
    launcher.setAttribute("aria-expanded", "false");
  };

  const show = (app: WebChatPanel, mayTakeFocus: () => boolean) => {
    const takeFocus = mayTakeFocus();
    const from = launcher.getBoundingClientRect();
    notice.textContent = "";
    isOpen = true;
    launcher.hidden = true;
    launcher.setAttribute("aria-expanded", "true");
    // Read each time: some sites switch language, and direction, without a page load
    readDirection();
    app.open(takeFocus, from);
  };

  const setUnread = (count: number) => {
    const label = LOADER_TEXT.launcher(settings.name);
    launcher.setAttribute("aria-label", count ? `${label}, ${LOADER_TEXT.unread(count)}` : label);
    badge.textContent = count ? (count > 99 ? "99+" : String(count)) : "";
    // Heard, not seen, as the badge shows it. Not what was there already when the page loaded
    if (unread !== null && count > unread && !isOpen) {
      notice.classList.add("heard");
      notice.textContent = LOADER_TEXT.unread(count);
    }
    unread = count;
  };

  const mountApp = async () => {
    const app = await loadApp(attempts++);
    if (isGone) throw new Error();
    return app.mountV1({
      container,
      addStyles: host.addStyles,
      settings: payload,
      requestClose() {
        hide();
        launcher.focus();
      },
      embed: { widgetKey, apiBase },
      setUnread,
      remove() {
        dispose();
        removeHost();
        log("Hidden: the API says that Web chat is not for this page.");
      },
    });
  };
  const load = () =>
    (loading ??= mountApp().then(
      (mounted) => (panel = mounted),
      (error: unknown) => {
        loading = null;
        throw error;
      },
    ));

  /** The chat cannot run: the WhatsApp widget, if there is one, takes its place again. */
  const handBack = (focus: boolean) => {
    const button = findWhatsappButton();
    if (!button) return false;
    dispose();
    removeHost();
    if (focus) button.focus();
    log("The chat could not be loaded.");
    return true;
  };

  launcher.addEventListener("click", async () => {
    if (isWaiting) return;
    const mayTakeFocus = noteFocus();
    if (!panel) {
      isWaiting = true;
      launcher.classList.add("loading");
      // Heard, not seen: the launcher itself shows that it is busy
      notice.classList.add("heard");
      notice.textContent = LOADER_TEXT.loading;
      try {
        panel = await load();
        notice.textContent = "";
      } catch {
        if (isGone || handBack(mayTakeFocus())) return;
        notice.classList.remove("heard");
        notice.textContent = LOADER_TEXT.loadFailed;
        log("The chat could not be loaded.");
        return;
      } finally {
        isWaiting = false;
        launcher.classList.remove("loading");
      }
    }
    if (!isGone) show(panel, mayTakeFocus);
  });

  const stopKeys = guardKeys(container, (event) => panel?.handleKey(event));
  const restoreFocus = followFocus(host.element);
  const onAttach = () => {
    readDirection();
    panel?.reattached?.();
    restoreFocus();
  };
  const onScroll = () => launcher.classList.toggle("short", window.scrollY > SHORTEN_AT);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  const wasFocused = isWhatsappFocused();
  const stopHiding = addStyles(document, HIDE_WHATSAPP, host.element);
  const dispose = () => {
    if (isGone) return;
    isGone = true;
    window.removeEventListener("scroll", onScroll);
    stopHiding();
    stopKeys();
  };
  const removeHost = keepOnPage(host.element, onAttach, () => {
    dispose();
    if (panel?.unmount) panel.unmount();
    else panel?.hide();
    log("Hidden: the page keeps removing the chat.");
  });
  if (wasFocused) launcher.focus();
  // Unread messages show before the chat is opened. If this fails, hand back to WhatsApp or retry on click
  if (isReturning(apiBase)) {
    load().catch(() => {
      if (!isGone && !isWaiting) handBack(false);
    });
  }
  return host.element;
};
