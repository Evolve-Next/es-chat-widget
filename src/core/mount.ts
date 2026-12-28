import type { WidgetConfig } from "./config";
import { h, icon, multiline } from "./dom";
import { CLOSE_PATH, WHATSAPP_PATH } from "./icons";

/** The "need help?" bubble that pops up above the launcher if the visitor hasn't opened the chat. */
export interface NudgeOptions {
  /** Delay before the bubble shows. Default 10 000 ms. */
  delayMs?: number;
  /** Bubble text. Default "Hey there! Need assistance?". */
  text?: string;
}

export interface MountOptions {
  /** Show the nudge bubble. Off by default until the API exposes a per-widget setting. */
  nudge?: NudgeOptions | false;
  /** Position inside `target` instead of fixed to the viewport (app preview, Storybook). */
  inline?: boolean;
  /** Render already open, without the opening animation delay. */
  open?: boolean;
  /** Clock for the bubble timestamp; injected so tests and stories are deterministic. */
  now?: () => Date;
}

/** Handle returned by {@link mount}. */
export interface WidgetHandle {
  /** The `.es-chat-container` element. */
  readonly root: HTMLElement;
  readonly isOpen: boolean;
  open(): void;
  close(): void;
  toggle(): void;
  /** Removes the widget, its timers and its document listeners. Safe to call twice. */
  destroy(): void;
}

/** Delay between pressing the launcher and the chat box sliding in (matches the press animation). */
export const LAUNCH_DELAY_MS = 300;
const NUDGE_HIDE_MS = 400;
const DEFAULT_NUDGE = { delayMs: 10_000, text: "Hey there! Need assistance?" };

/** `link` if it is an absolute https: URL, else `null`: anything else never becomes an `href`. */
const httpsLink = (link: string | null | undefined): string | null => {
  if (!link) return null;
  try {
    return new URL(link).protocol === "https:" ? link : null;
  } catch {
    return null;
  }
};

const formatTime = (date: Date) => date.toLocaleString([], { hour: "numeric", minute: "2-digit", hour12: true });

/**
 * Renders the chat widget for `config` into `target` and wires its behaviour.
 *
 * The DOM and `.es-*` class names match the pre-Vite widget so existing customer CSS overrides keep working.
 * All business-supplied strings are rendered as text.
 */
export const mount = (target: HTMLElement, config: WidgetConfig, options: MountOptions = {}): WidgetHandle => {
  const { colors } = config;
  const now = options.now ?? (() => new Date());
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  };

  let isOpen = false;
  let interacted = false;
  let destroyed = false;

  // Launcher
  const launcher = h(
    "button",
    {
      className: "es-chat-iconButton",
      attrs: { type: "button", "aria-label": "Chat with us", "aria-expanded": "false" },
    },
    [icon(WHATSAPP_PATH, "0 0 24 24", colors.secondary)],
  );

  // Header
  const avatarChildren: Node[] = [];
  if (config.businessLogo) {
    const logo = h("img", {
      attrs: {
        src: config.businessLogo,
        alt: `${config.businessName} logo`,
        loading: "lazy",
        width: "60",
        height: "60",
      },
    });
    logo.addEventListener("error", () => logo.remove(), { once: true });
    avatarChildren.push(logo);
  }
  avatarChildren.push(h("span", { className: "es-status", style: { backgroundColor: colors.status } }));

  const dismiss = h("button", { className: "es-chat-dismiss", attrs: { type: "button", "aria-label": "Close chat" } }, [
    icon(CLOSE_PATH, "0 0 20 20", colors.primary, { "fill-rule": "evenodd", "clip-rule": "evenodd" }),
  ]);

  const header = h("div", { className: "es-header", style: { backgroundColor: colors.foreGround } }, [
    h("div", { className: "es-avatar" }, avatarChildren),
    h("div", { className: "es-main" }, [
      h("h5", { className: "es-name", style: { color: colors.primary }, text: config.businessName }),
      h("h6", { className: "es-desc", style: { color: colors.primary }, text: config.businessStatus }),
    ]),
    dismiss,
  ]);

  // Body
  const time = h("h6", { className: "es-time" });
  const cloud = h("div", { className: "es-chat-cloud" }, [
    h("div", { className: "es-content" }, [
      h("h5", { className: "es-sender", text: config.businessName }),
      h("h6", { className: "es-message" }, multiline(config.welcomeMessage)),
      time,
    ]),
  ]);
  const body = h("div", { className: "es-body" }, [cloud]);

  // Footer: without an https: link the button has no href, stays reachable by keyboard and only closes the chat box.
  const href = httpsLink(config.buttonLink);
  const linkAttrs = { ...(href ? { href } : {}), target: "_blank", rel: "noopener" };
  const startButton = h(
    "a",
    {
      className: "es-start-button",
      attrs: href ? linkAttrs : { ...linkAttrs, role: "button", tabindex: "0" },
      style: { backgroundColor: colors.secondary },
    },
    [
      icon(WHATSAPP_PATH, "0 0 24 24", colors.primary),
      h("span", { className: "es-label label", text: config.buttonLabel }),
    ],
  );
  const footer = h("div", { className: "es-footer" }, [
    startButton,
    h("p", { className: "es-powered-by" }, [
      document.createTextNode("POWERED BY "),
      h("a", { attrs: linkAttrs, text: config.brandName }),
    ]),
  ]);

  const chatBox = h("div", { className: "es-chat-box", attrs: { role: "dialog", "aria-label": config.businessName } }, [
    header,
    body,
    footer,
  ]);

  // Nudge
  const nudge = options.nudge ? { ...DEFAULT_NUDGE, ...options.nudge } : null;
  const nudgeClose = h("button", {
    className: "es-close",
    attrs: { type: "button", "aria-label": "Dismiss" },
    text: "×",
  });
  const nudgeEl = nudge
    ? h("div", { className: "es-notification-bubble", attrs: { role: "status" } }, [
        h("p", { text: nudge.text }),
        nudgeClose,
      ])
    : null;

  const root = h(
    "div",
    {
      className: [
        "es-chat-container",
        config.orientation === "left" ? "es-left" : "es-right",
        options.inline ? "es-inline" : "",
      ]
        .filter(Boolean)
        .join(" "),
    },
    [...(nudgeEl ? [nudgeEl] : []), chatBox, launcher],
  );

  // Behaviour
  const hideNudge = () => {
    if (!nudgeEl) return;
    nudgeEl.classList.remove("es-show");
    later(() => (nudgeEl.style.display = "none"), NUDGE_HIDE_MS);
  };

  const open = () => {
    if (isOpen || destroyed) return;
    isOpen = true;
    interacted = true;
    hideNudge();
    time.textContent = formatTime(now());
    chatBox.classList.add("es-show");
    launcher.classList.add("es-clicked");
    launcher.setAttribute("aria-expanded", "true");
    later(() => cloud.classList.add("es-show"), 0);
  };

  const close = () => {
    if (!isOpen || destroyed) return;
    isOpen = false;
    chatBox.classList.remove("es-show");
    launcher.classList.remove("es-clicked");
    launcher.setAttribute("aria-expanded", "false");
    later(() => cloud.classList.remove("es-show"), 0);
  };

  const toggle = () => (isOpen ? close() : open());

  const onKeydown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && isOpen) {
      close();
      launcher.focus();
    }
  };

  launcher.addEventListener("click", () => {
    interacted = true;
    hideNudge();
    later(open, LAUNCH_DELAY_MS);
  });
  dismiss.addEventListener("click", () => {
    close();
    launcher.focus();
  });
  // Opening WhatsApp in a new tab closes the chat box behind it, as before.
  startButton.addEventListener("click", close);
  if (!href) {
    startButton.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      startButton.click();
    });
  }
  document.addEventListener("keydown", onKeydown);

  if (nudgeEl && nudge) {
    nudgeClose.addEventListener("click", (event) => {
      event.stopPropagation();
      interacted = true;
      hideNudge();
    });
    nudgeEl.addEventListener("click", () => launcher.click());
    later(() => {
      if (interacted) return;
      nudgeEl.style.display = "flex";
      requestAnimationFrame(() => requestAnimationFrame(() => nudgeEl.classList.add("es-show")));
    }, nudge.delayMs);
  }

  target.append(root);

  if (options.open) {
    open();
    cloud.classList.add("es-show");
  }

  return {
    root,
    get isOpen() {
      return isOpen;
    },
    open,
    close,
    toggle,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const id of timers) clearTimeout(id);
      timers.clear();
      document.removeEventListener("keydown", onKeydown);
      root.remove();
    },
  };
};
