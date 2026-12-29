import css from "../styles/webchat.scss?inline";
import { element, safeLink } from "./dom";
import type { PanelHandle, PanelOptions } from "./shell";

const addLink = (target: HTMLElement, label: string, url: string | null | undefined, protocols = ["https:"]) => {
  const href = safeLink(url, protocols);
  if (href)
    target.append(element(target.ownerDocument, "a", label, { href, target: "_blank", rel: "noopener noreferrer" }));
};

export function mountPanel(target: HTMLElement, options: PanelOptions): PanelHandle {
  const { settings, close } = options,
    doc = target.ownerDocument;
  const style = element(doc, "style", css);
  const root = element(doc, "section", undefined, {
    class: "wc-panel",
    role: "dialog",
    "aria-label": settings.appearance.name,
  });
  const header = element(doc, "header", undefined, { class: "wc-header" });
  const avatarUrl = safeLink(settings.appearance.avatar_url);
  if (avatarUrl) {
    const avatar = element(doc, "img", undefined, {
      src: avatarUrl,
      alt: "",
      class: "wc-avatar",
      referrerpolicy: "no-referrer",
    });
    avatar.addEventListener("error", () => avatar.remove(), { once: true });
    header.append(avatar);
  } else header.append(element(doc, "span", "✦", { class: "wc-avatar wc-icon", "aria-hidden": "true" }));
  header.append(element(doc, "h2", settings.appearance.name, { dir: "auto" }));
  const dismiss = element(doc, "button", "×", { class: "wc-dismiss", type: "button", "aria-label": "Minimize chat" });
  dismiss.addEventListener("click", close);
  header.append(dismiss);
  const body = element(doc, "div", undefined, { class: "wc-body", role: "log", "aria-live": "polite" });
  body.append(element(doc, "p", settings.welcome.message, { class: "wc-bubble wc-business", dir: "auto" }));
  const starters = element(doc, "div", undefined, { class: "wc-starters" });
  const status = element(doc, "p", "", { role: "status", class: "wc-status" });
  const unavailable = () => {
    status.textContent = settings.unavailable_message;
    if (settings.whatsapp.enabled && !status.querySelector("a"))
      addLink(status, "Continue on WhatsApp", settings.whatsapp.url);
  };
  settings.welcome.starters.slice(0, 4).forEach((label) => {
    const button = element(doc, "button", label, { type: "button", dir: "auto" });
    button.addEventListener("click", unavailable);
    starters.append(button);
  });
  body.append(starters, status);
  const form = element(doc, "form", undefined, { class: "wc-composer" });
  const input = element(doc, "textarea", undefined, {
    rows: "2",
    maxlength: "4096",
    placeholder: "Type a message…",
    "aria-label": "Message",
    dir: "auto",
  });
  const send = element(doc, "button", "Send", { type: "submit", "aria-label": "Send message" });
  form.append(input, send);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (input.value.trim()) unavailable();
  });
  const footer = element(doc, "footer", undefined, { class: "wc-footer" });
  addLink(footer, "Privacy policy", settings.privacy_url);
  if (settings.branding.name)
    footer.append(element(doc, "span", "Powered by " + settings.branding.name, { dir: "auto" }));
  root.append(header, body, form, footer);
  target.append(style, root);
  return {
    show() {
      root.hidden = false;
      input.focus();
    },
    hide() {
      root.hidden = true;
    },
    destroy() {
      style.remove();
      root.remove();
    },
  };
}
