import css from "../styles/webchat.scss?inline";
import { verifyVisitor } from "./challenge";
import type { PublicMessage } from "./contract";
import { element, safeLink } from "./dom";
import type { SessionView } from "./session";
import { WebchatSession } from "./session";
import type { PanelHandle, PanelOptions } from "./shell";

const addLink = (target: HTMLElement, label: string, url: string | null | undefined, protocols = ["https:"]) => {
  const href = safeLink(url, protocols);
  if (href)
    target.append(element(target.ownerDocument, "a", label, { href, target: "_blank", rel: "noopener noreferrer" }));
};
const messageText = (m: PublicMessage): string =>
  m.type === "text"
    ? (m.text?.body ?? "")
    : m.type === "interactive"
      ? "Interactive message"
      : "This message cannot be displayed. Please refresh the chat.";

export function mountPanel(target: HTMLElement, options: PanelOptions): PanelHandle {
  const { settings, close } = options,
    doc = target.ownerDocument,
    win = doc.defaultView!;
  const style = element(doc, "style", css);
  const root = element(doc, "section", undefined, {
    class: "wc-panel",
    role: "dialog",
    tabindex: "-1",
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
  } else header.append(element(doc, "span", "", { class: "wc-avatar wc-icon", "aria-hidden": "true" }));
  const heading = element(doc, "div", undefined, { class: "wc-heading" });
  heading.append(
    element(doc, "h2", settings.appearance.name, { dir: "auto" }),
    element(doc, "span", "Web chat", { class: "wc-channel-label" }),
  );
  header.append(heading);
  const menu = element(doc, "details", undefined, { class: "wc-menu" });
  const menuButton = element(doc, "summary", "⋯", { "aria-label": "Options" });
  const toolbar = element(doc, "div", undefined, { class: "wc-toolbar" });
  menu.append(menuButton, toolbar);
  header.append(menu);
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menu.open) {
      event.stopPropagation();
      menu.open = false;
      menuButton.focus();
    }
  });

  const dismiss = element(doc, "button", "×", { class: "wc-dismiss", type: "button", "aria-label": "Minimize chat" });
  dismiss.addEventListener("click", close);
  header.append(dismiss);

  const reset = element(doc, "button", "Start new chat", { type: "button" });
  reset.hidden = true;
  reset.addEventListener("click", () => {
    if (win.confirm("Start a new chat? The previous conversation will no longer be available in this browser.")) {
      menu.open = false;
      void session?.reset();
    }
  });
  toolbar.append(reset);
  if (settings.whatsapp.enabled) addLink(toolbar, "Continue on WhatsApp", settings.whatsapp.url);
  const body = element(doc, "div", undefined, { class: "wc-body" });
  const older = element(doc, "button", "Load earlier messages", { type: "button", class: "wc-earlier" });
  older.addEventListener("click", () => void session?.older());
  older.hidden = true;
  const welcome = element(doc, "div", undefined, { class: "wc-welcome" });
  const welcomeMark = element(doc, "span", "", { class: "wc-welcome-mark", "aria-hidden": "true" });
  const welcomeMessage = element(doc, "p", settings.welcome.message, {
    class: "wc-bubble wc-business wc-welcome-message",
    dir: "auto",
  });
  const starters = element(doc, "div", undefined, { class: "wc-starters" });
  welcome.append(welcomeMark, welcomeMessage, starters);
  const timeline = element(doc, "div", undefined, { role: "log", "aria-live": "polite", "aria-label": "Conversation" });
  const status = element(doc, "div", "", { role: "status", class: "wc-status" });
  const storageWarning = element(
    doc,
    "p",
    "Browser storage is unavailable. Refreshing or leaving may end this conversation.",
    { class: "wc-warning", role: "status" },
  );
  storageWarning.hidden = true;
  const typing = element(doc, "p", settings.appearance.name + " is typing…", {
    class: "wc-typing",
    "aria-live": "polite",
  });
  typing.hidden = true;
  const reconnecting = element(doc, "p", "Reconnecting…", { class: "wc-typing", role: "status" });
  reconnecting.hidden = true;
  const jump = element(doc, "button", "New messages ↓", { type: "button", class: "wc-jump" });
  jump.hidden = true;
  jump.addEventListener("click", () => {
    body.scrollTop = body.scrollHeight;
    checkRead();
  });
  const form = element(doc, "form", undefined, { class: "wc-composer" });
  const input = element(doc, "textarea", undefined, {
    rows: "1",
    maxlength: "4096",
    placeholder: "Type a message…",
    "aria-label": "Message",
    dir: "auto",
  });
  const send = element(doc, "button", "Send", { type: "submit", "aria-label": "Send message" });
  const counter = element(doc, "span", "", { class: "wc-counter", "aria-live": "off" });
  form.append(input, send, counter);
  const footer = element(doc, "footer", undefined, { class: "wc-footer" });
  addLink(footer, "Privacy policy", settings.privacy_url);
  if (settings.branding.name)
    footer.append(element(doc, "span", "Powered by " + settings.branding.name, { dir: "auto" }));
  const challenge = element(doc, "div", undefined, { "aria-hidden": "true" });
  body.append(older, welcome, timeline, status, storageWarning, typing, reconnecting, jump);
  root.append(header, body, form, footer, challenge);
  target.append(style, root);
  let view: SessionView | undefined,
    shown = false,
    disposed = false;
  let lastRead: string | undefined;
  let muted = false,
    audio: AudioContext | undefined,
    previousUnread = 0;
  const mute = element(doc, "button", "Mute sound", { type: "button", "aria-pressed": "false" });
  toolbar.append(mute);
  const armSound = () => {
    try {
      audio ??= new AudioContext();
      if (audio.state === "suspended") void audio.resume().catch(() => {});
    } catch {
      /* blocked by browser */
    }
  };
  mute.addEventListener("click", () => {
    muted = !muted;
    mute.textContent = muted ? "Unmute sound" : "Mute sound";
    mute.setAttribute("aria-pressed", String(muted));
    if (!muted) armSound();
  });
  const beep = (id: string) => {
    if (!audio || audio.state !== "running" || muted || !session) return;
    void session.store
      .claimSound(id)
      .then((allowed) => {
        if (!allowed || !audio) return;
        const o = audio.createOscillator(),
          g = audio.createGain();
        o.frequency.value = 540;
        g.gain.value = 0.035;
        o.connect(g);
        g.connect(audio.destination);
        o.start();
        o.stop(audio.currentTime + 0.15);
      })
      .catch(() => {});
  };
  let lastDraft: string | undefined;
  const checkRead = () => {
    if (!view || !session || !shown || doc.hidden) return;
    const bounds = body.getBoundingClientRect();
    const received = view.messages.filter((m) => m.sender === "business");
    const last = received.at(-1);
    if (last) session.receipt("message.delivered", last.id);
    const visible = received
      .filter((m) => {
        const node = timeline.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(m.id) + '"]');
        if (!node) return false;
        const box = node.getBoundingClientRect();
        return box.bottom > bounds.top && box.bottom <= bounds.bottom;
      })
      .at(-1);
    if (visible && lastRead !== visible.id) {
      lastRead = visible.id;
      session.receipt("message.read", visible.id);
    }
    jump.hidden = body.scrollTop + body.clientHeight >= body.scrollHeight - 8 || view.unread <= 0;
    jump.textContent = view.unread + " new messages ↓";
  };
  body.addEventListener("scroll", checkRead);
  const logNodes = new Map<string, HTMLElement>();
  const render = (next: SessionView) => {
    view = next;
    const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
    const oldHeight = body.scrollHeight,
      oldTop = body.scrollTop;
    if (!next.started) lastRead = undefined;
    welcome.hidden = next.started;
    starters.hidden = next.started || next.pending.length > 0;
    reset.hidden = !next.started && !next.pending.length;
    older.hidden = !next.hasOlder;
    typing.hidden = !next.typing;
    reconnecting.hidden = !next.reconnecting;
    storageWarning.hidden = !next.storageWarning;
    const desired: HTMLElement[] = [];
    const live = new Set<string>();
    const logNode = (key: string, create: () => HTMLElement) => {
      live.add(key);
      let node = logNodes.get(key);
      if (!node) {
        node = create();
        logNodes.set(key, node);
      }
      desired.push(node);
      return node;
    };
    const pos = next.snapshot?.receipts.business;
    const indexOf = (id: string | null | undefined) => next.messages.findIndex((m) => m.id === id);
    let day = "";
    next.messages.forEach((m, index) => {
      const date = new Date(m.created_at),
        today = date.toLocaleDateString();
      if (today !== day) {
        day = today;
        logNode("day:" + today, () =>
          element(doc, "div", date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }), {
            class: "wc-day",
          }),
        );
      }
      const bubble = logNode("message:" + m.id, () =>
        element(doc, "p", messageText(m), {
          class: "wc-bubble " + (m.sender === "visitor" ? "wc-visitor" : "wc-business"),
          dir: "auto",
          "data-message-id": m.id,
        }),
      );
      if (bubble.textContent !== messageText(m)) bubble.textContent = messageText(m);
      const timestamp = new Date(m.created_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      if (m.sender === "visitor") {
        const state =
          indexOf(pos?.read.through_message_id) >= index
            ? "Read"
            : indexOf(pos?.delivered.through_message_id) >= index
              ? "Delivered"
              : "Sent";
        const row = logNode("receipt:" + m.id, () => element(doc, "small", undefined, { class: "wc-receipt" }));
        if (row.textContent !== timestamp + " · " + state) row.textContent = timestamp + " · " + state;
        row.setAttribute("aria-label", state);
      } else logNode("timestamp:" + m.id, () => element(doc, "small", timestamp, { class: "wc-timestamp" }));
    });
    next.pending.forEach((p) => {
      const failed = next.failed.has(p.id);
      const retryable = failed && !p.terminal && !next.updateRequired;
      logNode("pending:" + p.id + ":" + failed + ":" + retryable, () => {
        const bubble = element(doc, "div", undefined, { class: "wc-bubble wc-visitor" });
        bubble.append(element(doc, "span", p.text, { dir: "auto" }));
        bubble.append(element(doc, "small", failed ? "Not sent" : "Sending…", { class: "wc-pending" }));
        if (retryable) {
          const retry = element(doc, "button", "Retry", { type: "button" });
          retry.addEventListener("click", () => void session?.retry(p.id));
          bubble.append(retry);
        }
        return bubble;
      });
    });
    for (const [key, node] of logNodes)
      if (!live.has(key)) {
        node.remove();
        logNodes.delete(key);
      }
    desired.forEach((node, i) => {
      if (timeline.children[i] !== node) timeline.insertBefore(node, timeline.children[i] ?? null);
    });
    status.replaceChildren();
    const unavailable =
      next.availability && (next.started ? !next.availability.can_send : !next.availability.can_start);
    if (next.status || unavailable) {
      status.textContent = next.status || settings.unavailable_message;
      if (unavailable && settings.whatsapp.enabled) addLink(status, "Continue on WhatsApp", settings.whatsapp.url);
      if (unavailable) {
        const retry = element(doc, "button", "Try again", { type: "button" });
        retry.addEventListener("click", () => void session?.refreshAvailability());
        status.append(retry);
      }
    }
    if (next.draft !== lastDraft) {
      lastDraft = next.draft;
      if (next.draft !== undefined) input.value = next.draft;
    }
    send.disabled = !!unavailable || !!next.updateRequired || (next.retryAfter ?? 0) > 0;
    if (next.unread > previousUnread && (!shown || doc.hidden)) {
      const latest = next.lastUnreadMessageId ?? next.messages.filter((m) => m.sender === "business").at(-1)?.id;
      if (latest) beep(latest);
    }
    previousUnread = next.unread;
    options.setUnread?.(next.unread);
    if (atBottom) body.scrollTop = body.scrollHeight;
    else if (next.hasOlder && oldTop === 0) body.scrollTop = body.scrollHeight - oldHeight;
    checkRead();
  };
  const session = options.api
    ? new WebchatSession({
        win,
        api: options.api,
        settings,
        notify: render,
        verify: (siteKey) => verifyVisitor(win, challenge, siteKey),
        hideWidget: options.hideWidget ?? close,
      })
    : undefined;
  const submit = (value: string) => {
    if (!value.trim() || value.length > 4096) return;
    armSound();
    if (view?.updateRequired || (view?.retryAfter ?? 0) > 0) return;
    if (!session) {
      status.textContent = settings.unavailable_message;
      return;
    }
    if (view?.availability && (view.started ? !view.availability.can_send : !view.availability.can_start)) return;
    if (view?.draft !== undefined && !win.confirm("This chat has expired. Send this message to start a new chat?"))
      return;
    input.value = "";
    input.style.height = "";
    counter.textContent = "";
    void session.send(value);
  };
  settings.welcome.starters.slice(0, 4).forEach((label) => {
    const button = element(doc, "button", label, { type: "button", dir: "auto" });
    button.addEventListener("click", () => submit(label));
    starters.append(button);
  });
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 112) + "px";
    counter.textContent = input.value.length >= 3800 ? input.value.length + "/4096" : "";
    session?.typing(input.value);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit(input.value);
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit(input.value);
  });
  return {
    show() {
      if (disposed) return;
      shown = true;
      root.hidden = false;
      if (win.matchMedia("(pointer: coarse)").matches) root.focus();
      else input.focus();
      armSound();
      session?.show();
    },
    hide() {
      shown = false;
      root.hidden = true;
      session?.hide();
    },
    destroy() {
      disposed = true;
      session?.destroy();
      void audio?.close().catch(() => {});
      style.remove();
      root.remove();
    },
  };
}
