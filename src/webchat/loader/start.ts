import { h, icon } from "../../core/dom";
import type { WebChatApp, WebChatPanel } from "../app-interface";
import { paint } from "../colour";
import { readLauncher } from "../contract";
import { hasStoredChat } from "../conversation/store";
import { DEFAULT_LAUNCHER } from "../settings";
import { LOADER_TEXT } from "../strings";
import { followFocus, mayMoveFocus, noteFocus } from "./focus";
import { addStyles, createHost, guardKeys } from "./host";
import styles from "./loader.scss?inline";
import { keepOnPage, watchPage } from "./page";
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
/** `:not(#_#_)` is true for everything and weighs more than the page's own `!important` rules for these classes. */
const WHATSAPP = ".es-chat-container:not(.es-inline):not(#_#_)";
const WHATSAPP_BUTTON = `${WHATSAPP} .es-chat-iconButton`;
const HIDE_WHATSAPP = `${WHATSAPP_BUTTON},${WHATSAPP} .es-notification-bubble{display:none!important}`;
/** `app.js` that takes longer counts as not loaded. Long enough for a slow phone connection. */
const APP_TIMEOUT_MS = 20_000;
/** A tap on the WhatsApp widget opens its chat box within this time. */
const WHATSAPP_OPENS_MS = 500;

const log = (message: string) => console.info(`[Web chat] ${message}`);

/**
 * Waits until the page is parsed, not for its deferred scripts: React refuses a page with a foreign element between its
 * own, but not after them.
 */
const whenBodyReady = (doc: Document) =>
  doc.readyState !== "loading"
    ? Promise.resolve()
    : new Promise<void>((resolve) => doc.addEventListener("readystatechange", () => resolve(), { once: true }));

/** Firefox and Safari count a module that is asked for earlier as a part of the page, and its `load` waits for it. */
const whenPageLoaded = () =>
  document.readyState === "complete"
    ? Promise.resolve()
    : new Promise<unknown>((resolve) => window.addEventListener("load", resolve, { once: true }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The button of a WhatsApp widget that the page shows, apart from our own rule. */
const findWhatsappButton = () =>
  [...document.querySelectorAll(WHATSAPP)]
    .find((widget) => widget.getClientRects().length)
    ?.querySelector<HTMLElement>(".es-chat-iconButton");

/**
 * Notes taps on the WhatsApp widget until `stop`. `closed` waits until there is a body and no WhatsApp chat box is open or
 * about to open, so that Web chat never covers one.
 */
const watchWhatsapp = () => {
  let tappedAt = -Infinity;
  const onClick = ({ target }: Event) => {
    if (target instanceof Element && target.closest(WHATSAPP)) tappedAt = performance.now();
  };
  window.addEventListener("click", onClick, true);
  return {
    stop: () => window.removeEventListener("click", onClick, true),
    async closed() {
      while (
        !document.body ||
        document.querySelector(`${WHATSAPP} .es-chat-box.es-show`) ||
        performance.now() - tappedAt < WHATSAPP_OPENS_MS
      )
        await sleep(WHATSAPP_OPENS_MS);
    },
  };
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
  const whatsapp = watchWhatsapp();
  let payload: unknown;
  try {
    payload = await loadWithRetry(source, widgetKey);
  } catch (error) {
    log(`Hidden: settings could not be loaded (${error instanceof Error ? error.message : "unknown"}).`);
    whatsapp.stop();
    return null;
  }
  const settings = readLauncher(payload);
  if (!settings) {
    log("Hidden: not enabled.");
    whatsapp.stop();
    return null;
  }
  await whenBodyReady(document);
  await whatsapp.closed();
  whatsapp.stop();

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
  /** The last try to open the chat or to load it failed. */
  let hasFailed = false;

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
    const app = await Promise.race([
      loadApp(attempts++),
      sleep(APP_TIMEOUT_MS).then(() => {
        throw new Error();
      }),
    ]);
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
        leave();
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

  /** Takes Web chat off the page, and with it the rule that hides the WhatsApp widget. Focus goes on to that one. */
  const leave = (mayTakeFocus = mayMoveFocus() && document.activeElement === host.element) => {
    dispose();
    removeHost();
    if (mayTakeFocus) findWhatsappButton()?.focus();
  };
  /** The chat cannot run: the WhatsApp widget, if there is one, takes its place again. */
  const handBack = (mayTakeFocus?: boolean) => {
    hasFailed = true;
    if (isGone || !findWhatsappButton()) return isGone;
    leave(mayTakeFocus);
    log("The chat could not be loaded.");
    return true;
  };

  launcher.addEventListener("click", async () => {
    if (isWaiting) return;
    const mayTakeFocus = noteFocus();
    try {
      if (!panel) {
        isWaiting = true;
        launcher.classList.add("loading");
        // Heard, not seen: the launcher itself shows that it is busy
        notice.classList.add("heard");
        notice.textContent = LOADER_TEXT.loading;
        try {
          panel = await load();
          notice.textContent = "";
        } finally {
          isWaiting = false;
          launcher.classList.remove("loading");
        }
      }
      if (!isGone) show(panel, mayTakeFocus);
      hasFailed = false;
    } catch {
      isOpen = launcher.hidden = false;
      launcher.setAttribute("aria-expanded", "false");
      if (handBack(mayTakeFocus())) return;
      notice.classList.remove("heard");
      notice.textContent = LOADER_TEXT.loadFailed;
      log("The chat could not be loaded.");
    }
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
  // It may come only after our failure
  const stopWatching = watchPage(() => {
    if (hasFailed && !isWaiting) handBack();
  });
  const wasFocused = mayMoveFocus() && document.activeElement?.matches(WHATSAPP_BUTTON);
  const dispose = () => {
    if (isGone) return;
    isGone = true;
    window.removeEventListener("scroll", onScroll);
    stopWatching();
    stopHiding();
    stopKeys();
  };
  const removeHost = keepOnPage(host.element, onAttach, () => {
    dispose();
    if (panel?.unmount) panel.unmount();
    else panel?.hide();
    log("Hidden: the page keeps removing the chat.");
  });
  const stopHiding = addStyles(document, HIDE_WHATSAPP, host.element);
  if (wasFocused) launcher.focus();
  // Unread messages show before the chat is opened. If this fails, opening the chat tries again
  if (isReturning(apiBase)) {
    whenPageLoaded()
      .then(load)
      .then(
        () => (hasFailed = false),
        () => isWaiting || handBack(),
      );
  }
  return host.element;
};
