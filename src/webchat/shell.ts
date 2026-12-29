import type { WebchatApi } from "./api";
import type { Settings } from "./contract";
import { accentColor, color, contrast, element } from "./dom";

export interface PanelHandle {
  show(): void;
  hide(): void;
  destroy(): void;
}
export interface PanelOptions {
  settings: Settings;
  api?: WebchatApi;
  close: () => void;
}
export interface ShellOptions {
  document: Document;
  loadSettings: () => Promise<Settings>;
  loadPanel: () => Promise<{ mountPanel: (target: HTMLElement, options: PanelOptions) => PanelHandle | void }>;
  api?: WebchatApi;
}
export interface WidgetHandle {
  root: ShadowRoot;
  open(): void;
  close(): void;
  destroy(): void;
}

const SHELL_CSS = `
:host { all: initial; position:fixed; z-index:2147483000; bottom:20px; display:block; font-family:system-ui,sans-serif; direction:ltr; color:#111827; }
*,*::before,*::after{box-sizing:border-box}
button { font:inherit; cursor:pointer; }
button:focus-visible,a:focus-visible,textarea:focus-visible{outline:3px solid #818cf8; outline-offset:3px}
.wc-launch { position:absolute; bottom:0; right:0; border:0; padding:12px 18px; border-radius:30px; min-height:52px; min-width:90px; background:var(--wc-primary);color:var(--wc-contrast);box-shadow:0 6px 24px #0003;font-weight:650;white-space:nowrap; }
:host([data-position=left]) .wc-launch{left:0;right:auto}
.wc-slot{position:absolute;right:0;bottom:64px}
:host([data-position=left]) .wc-slot{left:0; right:auto}
.wc-loading{background:#fff;border-radius:12px;padding:16px;box-shadow:0 8px 25px #0003;white-space:nowrap}
.wc-badge { position:absolute; inset-inline-end:-9px; inset-block-start:-9px; border-radius:20px; background:#be123c; color:white; font-size:12px; padding:3px 6px }
[hidden]{display:none!important}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
`;

export async function startWidget(options: ShellOptions): Promise<WidgetHandle | null> {
  const { document: doc } = options;
  let settings: Settings;
  try {
    settings = await options.loadSettings();
  } catch {
    return null;
  }
  if (
    !settings ||
    settings.enabled !== true ||
    typeof settings.appearance?.name !== "string" ||
    typeof settings.welcome?.message !== "string" ||
    !Array.isArray(settings.welcome.starters) ||
    !settings.features ||
    !settings.whatsapp ||
    !settings.branding ||
    !doc.body
  )
    return null;
  const host = element(doc, "div", undefined, {
    "data-easysocial-webchat": "v1",
    "data-position": settings.appearance.position === "left" ? "left" : "right",
  });
  const root = host.attachShadow({ mode: "open" });
  const primary = color(settings.appearance.primary_color, "#2563eb");
  host.style.setProperty("all", "initial", "important");
  host.style.setProperty("position", "fixed", "important");
  host.style.setProperty("display", "block", "important");
  host.style.setProperty("bottom", "20px", "important");
  host.style.setProperty("z-index", "2147483000", "important");
  host.style.setProperty(settings.appearance.position === "left" ? "left" : "right", "20px", "important");
  host.style.setProperty("font-family", "system-ui,sans-serif", "important");
  host.style.setProperty("--wc-primary", primary);
  host.style.setProperty("--wc-contrast", contrast(primary));
  host.style.setProperty("--wc-accent", accentColor(primary));
  const businessBubble = color(settings.appearance.business_bubble_color, "#e8eef5");
  const visitorBubble = color(settings.appearance.visitor_bubble_color, primary);
  host.style.setProperty("--wc-business-bubble", businessBubble);
  host.style.setProperty("--wc-business-contrast", contrast(businessBubble));
  host.style.setProperty("--wc-visitor-bubble", visitorBubble);
  host.style.setProperty("--wc-visitor-contrast", contrast(visitorBubble));
  const style = element(doc, "style", SHELL_CSS);
  const launcher = element(doc, "button", "Chat", {
    class: "wc-launch",
    type: "button",
    "aria-expanded": "false",
    "aria-label": "Open chat",
  });
  const badge = element(doc, "span", undefined, { class: "wc-badge", "aria-live": "polite" });
  badge.hidden = true;
  launcher.append(badge);
  const slot = element(doc, "div", undefined, { class: "wc-slot" });
  slot.hidden = true;
  root.append(style, slot, launcher);
  // A second widget bundle may coexist with the WhatsApp widget: never change its styles or event handlers.
  doc.body.append(host);
  let opened = false,
    destroyed = false,
    loading = false;
  let panel: PanelHandle | void;
  const close = () => {
    if (!opened) return;
    opened = false;
    slot.hidden = true;
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-label", "Open chat");
    panel?.hide();
    launcher.focus();
  };
  const open = () => {
    if (opened || destroyed) return;
    opened = true;
    slot.hidden = false;
    launcher.setAttribute("aria-expanded", "true");
    launcher.setAttribute("aria-label", "Minimize chat");
    if (panel) {
      panel.show();
      return;
    }
    if (loading) return;
    loading = true;
    slot.replaceChildren(element(doc, "div", "Loading chat…", { class: "wc-loading", role: "status" }));
    void options
      .loadPanel()
      .then((module) => {
        if (destroyed) return;
        slot.replaceChildren();
        panel = module.mountPanel(slot, { settings, api: options.api, close });
        if (opened) panel?.show();
        else panel?.hide();
      })
      .catch(() => {
        if (!destroyed)
          slot.replaceChildren(
            element(doc, "div", "Chat is unavailable. Please try again.", { class: "wc-loading", role: "status" }),
          );
      })
      .finally(() => {
        loading = false;
      });
  };
  launcher.addEventListener("click", () => (opened ? close() : open()));
  root.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape") close();
  });
  return {
    root,
    open,
    close,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      panel?.destroy();
      host.remove();
    },
  };
}
