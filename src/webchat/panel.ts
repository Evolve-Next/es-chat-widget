import css from "../styles/webchat.scss?inline";
import { isWebchatError } from "./api";
import { verifyVisitor } from "./challenge";
import type { Outgoing } from "./contract";
import { element, safeLink } from "./dom";
import { renderFormatted } from "./format";
import { pageContext } from "./identity";
import { locationMap } from "./location-map";
import type { RenderedMessage } from "./messages";
import { renderPublicMessage } from "./messages";
import type { SessionView } from "./session";
import { WebchatSession } from "./session";
import type { PanelHandle, PanelOptions } from "./shell";
import type { UploadTask } from "./uploads";
import { createId, UploadQueue } from "./uploads";
import { VoiceRecorder } from "./voice";

const addLink = (target: HTMLElement, label: string, url: string | null | undefined, protocols = ["https:"]) => {
  const href = safeLink(url, protocols);
  if (href)
    target.append(element(target.ownerDocument, "a", label, { href, target: "_blank", rel: "noopener noreferrer" }));
};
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
  const welcomeBrand = element(doc, "div", undefined, { class: "wc-welcome-brand" });
  const monogram = (settings.appearance.name.trim().match(/\p{L}|\p{N}/u)?.[0] ?? "•").toLocaleUpperCase();
  const welcomeMark = element(doc, "span", monogram, { class: "wc-welcome-monogram", "aria-hidden": "true" });
  if (avatarUrl) {
    const photo = element(doc, "img", undefined, {
      src: avatarUrl,
      alt: "",
      referrerpolicy: "no-referrer",
      class: "wc-welcome-logo",
    });
    photo.addEventListener("error", () => photo.remove(), { once: true });
    welcomeMark.append(photo);
  }
  const introduction = element(doc, "div", undefined, { class: "wc-welcome-intro" });
  introduction.append(
    element(doc, "span", "Welcome to", { class: "wc-welcome-kicker" }),
    element(doc, "h3", settings.appearance.name, { dir: "auto" }),
  );
  welcomeBrand.append(welcomeMark, introduction);
  const welcomeMessage = element(doc, "p", undefined, {
    class: "wc-bubble wc-business wc-welcome-message",
    dir: "auto",
  });
  renderFormatted(welcomeMessage, settings.welcome.message);
  const starters = element(doc, "div", undefined, { class: "wc-starters" });
  const starterTitle = element(doc, "p", "Start with a question", { class: "wc-starter-title" });
  starterTitle.hidden = settings.welcome.starters.length === 0;
  welcome.append(welcomeBrand, welcomeMessage, starterTitle, starters);
  const timeline = element(doc, "div", undefined, { role: "log", "aria-live": "polite", "aria-label": "Conversation" });
  const pendingContainer = element(doc, "div", undefined, { class: "wc-pending-list" });
  const actionStatus = element(doc, "div", "", { role: "status", class: "wc-action-status" });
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
  const filesArea = element(doc, "section", undefined, { class: "wc-files" });
  filesArea.hidden = true;
  const captureArea = element(doc, "div", undefined, { class: "wc-capture" });
  captureArea.hidden = true;
  const form = element(doc, "form", undefined, { class: "wc-composer" });
  const attachMenu = element(doc, "details", undefined, { class: "wc-attach-menu" });
  const attachSummary = element(doc, "summary", "+", { "aria-label": "Add attachment or location" });
  const attachActions = element(doc, "div", undefined, { class: "wc-attach-actions" });
  const fileInput = element(doc, "input", undefined, {
    type: "file",
    multiple: "",
    "aria-label": "Choose files",
    accept:
      ".jpg,.jpeg,.png,.webp,.gif,.heic,.heif,.mp4,.mov,.webm,.mp3,.aac,.m4a,.ogg,.wav,.pdf,.docx,.xlsx,.pptx,.txt,.csv",
  });
  fileInput.hidden = true;
  attachMenu.hidden = true;
  attachMenu.append(attachSummary, attachActions, fileInput);
  const chooseFiles = element(doc, "button", "Attach files", { type: "button" });
  const voiceControl = element(doc, "button", "Record voice note", { type: "button" });
  const locationControl = element(doc, "button", "Share location", { type: "button" });
  attachActions.append(chooseFiles, voiceControl, locationControl);

  const input = element(doc, "textarea", undefined, {
    rows: "1",
    maxlength: "4096",
    placeholder: "Type a message…",
    "aria-label": "Message",
    dir: "auto",
  });
  const send = element(doc, "button", "Send", { type: "submit", "aria-label": "Send message" });
  const counter = element(doc, "span", "", { class: "wc-counter", "aria-live": "off" });
  form.append(attachMenu, input, send, counter);
  const footer = element(doc, "footer", undefined, { class: "wc-footer" });
  addLink(footer, "Privacy policy", settings.privacy_url);
  if (settings.branding.name)
    footer.append(element(doc, "span", "Powered by " + settings.branding.name, { dir: "auto" }));
  const challenge = element(doc, "div", undefined, { "aria-hidden": "true" });
  body.append(
    older,
    welcome,
    timeline,
    pendingContainer,
    actionStatus,
    status,
    storageWarning,
    typing,
    reconnecting,
    jump,
  );
  root.append(header, body, filesArea, captureArea, form, footer, challenge);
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
  const pendingCache = new Map<string, HTMLElement>();
  const dayCache = new Map<string, HTMLElement>();
  const cache = new Map<string, { key: string; rendered: RenderedMessage; row: HTMLElement; receipt: HTMLElement }>();
  const stale = new Set<string>();
  let actionRetry: { body: Outgoing; owner: string } | undefined;
  let recording: VoiceRecorder | undefined, previewUrl: string | undefined;
  let captureGeneration = 0;
  let captureKind: "voice" | "location" | undefined;
  const captureActive = (generation: number, owner: string) =>
    shown && !disposed && generation === captureGeneration && session?.authorizedSecret === owner;
  let lastOwner: string | null = null;
  const clearCapture = () => {
    captureGeneration++;
    captureKind = undefined;
    recording?.discard();
    recording = undefined;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = undefined;
    captureArea.replaceChildren();
    captureArea.hidden = true;
  };
  const disposeRows = () => {
    for (const entry of cache.values()) entry.rendered.destroy();
    cache.clear();
    timeline.replaceChildren();
  };
  const sendAction = async (
    body: Omit<Outgoing, "client_message_id">,
    existing?: { body: Outgoing; owner: string },
  ) => {
    const owner = session?.authorizedSecret;
    if (!session || !owner || view?.updateRequired) return false;
    const frozen = existing ?? {
      body: { ...body, client_message_id: createId(win, "cmsg_"), context: pageContext(win) } as Outgoing,
      owner,
    };
    if (frozen.owner !== owner) return false;
    actionRetry = undefined;
    actionStatus.replaceChildren();
    try {
      await session.sendAction(frozen.body, frozen.owner);
      return true;
    } catch (error) {
      if (session.authorizedSecret !== owner) return false;
      if (isWebchatError(error) && error.code === "STALE_INTERACTION") {
        const id = body.reply_to;
        if (typeof id === "string") {
          stale.add(id);
          const interaction = view?.messages.find((m) => m.id === id)?.interaction;
          if (interaction) stale.add(interaction.interaction_id);
        }
        actionStatus.textContent = "This option is no longer available. Please use the latest options.";
        if (view) render(view);
        return false;
      }
      if (isWebchatError(error) && ["MESSAGE_ID_CONFLICT", "WIDGET_UPDATE_REQUIRED"].includes(error.code)) {
        actionStatus.textContent =
          error.code === "WIDGET_UPDATE_REQUIRED"
            ? "Please refresh this page to use the latest chat widget."
            : "This action could not be sent. Choose it again.";
        return false;
      }
      actionStatus.textContent = "Could not send this action. Try again.";
      actionRetry = frozen;
      const retry = element(doc, "button", "Retry", { type: "button" });
      retry.addEventListener("click", () => {
        if (actionRetry) void sendAction(actionRetry.body, actionRetry);
      });
      actionStatus.append(retry);
      return false;
    }
  };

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
  const render = (next: SessionView) => {
    view = next;
    const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
    const oldHeight = body.scrollHeight,
      oldTop = body.scrollTop;
    if (!next.started) lastRead = undefined;
    welcome.hidden = next.started;
    starters.hidden = next.started || next.pending.length > 0;
    starterTitle.hidden = starters.hidden || !settings.welcome.starters.length;
    reset.hidden = !next.started && !next.pending.length;
    older.hidden = !next.hasOlder;
    typing.hidden = !next.typing;
    reconnecting.hidden = !next.reconnecting;
    storageWarning.hidden = !next.storageWarning;
    const owner = session?.authorizedSecret ?? null;
    if (lastOwner !== owner) {
      lastOwner = owner;
      disposeRows();
      stale.clear();
      actionRetry = undefined;
      actionStatus.replaceChildren();
      uploads?.clear();
      clearCapture();
    }
    const canUpload = !!(
      !next.updateRequired &&
      next.started &&
      next.availability?.can_upload &&
      settings.features.file_uploads
    );
    attachMenu.hidden = !next.started;
    chooseFiles.hidden = !canUpload;
    voiceControl.hidden = !(canUpload && settings.features.voice_notes);
    locationControl.hidden = !(
      !next.updateRequired &&
      next.started &&
      next.availability?.can_send &&
      settings.features.location
    );
    attachMenu.hidden = chooseFiles.hidden && voiceControl.hidden && locationControl.hidden;
    if (captureKind === "location" && locationControl.hidden) clearCapture();
    if (!canUpload) {
      uploads?.suspend();
      if (captureKind === "voice") clearCapture();
    }
    const pos = next.snapshot?.receipts.business;
    const indexOf = (id: string | null | undefined) => next.messages.findIndex((m) => m.id === id);
    const desired: HTMLElement[] = [];
    let day = "";
    const currentIds = new Set(next.messages.map((m) => m.id));
    for (const [id, entry] of cache)
      if (!currentIds.has(id)) {
        entry.rendered.destroy();
        entry.row.remove();
        cache.delete(id);
      }
    next.messages.forEach((m, index) => {
      const date = new Date(m.created_at),
        today = date.toLocaleDateString();
      if (today !== day) {
        day = today;
        const divider =
          dayCache.get(today) ??
          element(doc, "div", date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }), {
            class: "wc-day",
          });
        dayCache.set(today, divider);
        desired.push(divider);
      }
      const interaction = next.snapshot?.interactions.find(
        (x) => x.message_id === m.id || x.interaction.interaction_id === m.interaction?.interaction_id,
      )?.interaction;
      // A 409 only proves this attempt lost. The scoped server snapshot can show the
      // winning selection (including its repeated aliases); never mask that answer.
      const resolved = interaction?.state === "selected" || interaction?.state === "obsolete";
      if (resolved) {
        stale.delete(m.id);
        stale.delete(interaction.interaction_id);
      }
      const obsolete = !resolved && (stale.has(m.id) || (m.interaction && stale.has(m.interaction.interaction_id)));
      const effective =
        obsolete && m.interaction ? { ...m, interaction: { ...m.interaction, state: "obsolete" as const } } : m;
      const snapshot =
        obsolete && next.snapshot
          ? {
              ...next.snapshot,
              interactions: next.snapshot.interactions.filter(
                (x) => x.message_id !== m.id && x.interaction.interaction_id !== m.interaction?.interaction_id,
              ),
            }
          : next.snapshot;
      const key = JSON.stringify([
        effective,
        interaction,
        next.snapshot?.reactions.find((x) => x.message_id === m.id),
        next.availability?.can_react,
        m.type === "interactive" && next.availability?.can_send,
        m.type === "interactive" && next.availability?.can_submit_csat,
        m.type === "interactive" && next.interactionsSyncing,
        next.updateRequired,
      ]);
      let entry = cache.get(m.id);
      if (!entry || entry.key !== key) {
        entry?.rendered.destroy();
        entry?.row.remove();
        const rendered: RenderedMessage = options.api
          ? renderPublicMessage(doc, effective, {
              api: options.api,
              secret: () => session?.authorizedSecret ?? null,
              send: sendAction,
              snapshot,
              react: !next.updateRequired && next.availability?.can_react === true,
              canChoose: !next.updateRequired && !next.interactionsSyncing && next.availability?.can_send === true,
              canSubmitCsat:
                !next.updateRequired && !next.interactionsSyncing && next.availability?.can_submit_csat === true,
              stopOtherMedia: () => {
                for (const [id, item] of cache) if (id !== m.id) item.rendered.suspend?.();
              },
            })
          : { node: element(doc, "p", m.text?.body ?? "", { class: "wc-bubble wc-business" }), destroy() {} };
        const row = element(doc, "div", undefined, { class: "wc-message-row" });
        const receipt = element(doc, "small", undefined, {
          class: m.sender === "visitor" ? "wc-receipt" : "wc-timestamp",
        });
        row.append(rendered.node, receipt);
        entry = { key, rendered, row, receipt };
        cache.set(m.id, entry);
      }
      const timestamp = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      if (m.sender === "visitor") {
        const state =
          indexOf(pos?.read.through_message_id) >= index
            ? "Read"
            : indexOf(pos?.delivered.through_message_id) >= index
              ? "Delivered"
              : "Sent";
        if (entry.receipt.textContent !== timestamp + " · " + state)
          entry.receipt.textContent = timestamp + " · " + state;
        entry.receipt.setAttribute("aria-label", state);
      } else if (entry.receipt.textContent !== timestamp) entry.receipt.textContent = timestamp;
      desired.push(entry.row);
    });
    const keep = new Set(desired);
    for (const child of [...timeline.children]) if (!keep.has(child as HTMLElement)) child.remove();
    desired.forEach((node, i) => {
      if (timeline.children[i] !== node) timeline.insertBefore(node, timeline.children[i] ?? null);
    });
    const pendingNodes: HTMLElement[] = [];
    const pendingKeys = new Set<string>();
    next.pending.forEach((p) => {
      const retryable = next.failed.has(p.id) && !p.terminal && !next.updateRequired;
      const key = p.id + ":" + next.failed.has(p.id) + ":" + retryable;
      pendingKeys.add(key);
      const cached = pendingCache.get(key);
      if (cached) {
        const retry = cached.querySelector("button");
        if (retry) retry.disabled = (next.retryAfter ?? 0) > 0;
        pendingNodes.push(cached);
        return;
      }
      const bubble = element(doc, "div", undefined, { class: "wc-bubble wc-visitor" });
      const content = element(doc, "span", undefined, { dir: "auto" });
      renderFormatted(content, p.text);
      bubble.append(content);
      const failed = next.failed.has(p.id);
      bubble.append(element(doc, "small", failed ? "Not sent" : "Sending…", { class: "wc-pending" }));
      if (retryable) {
        const retry = element(doc, "button", "Retry", { type: "button" });
        retry.disabled = (next.retryAfter ?? 0) > 0;
        retry.addEventListener("click", () => void session?.retry(p.id));
        bubble.append(retry);
      }
      pendingCache.set(key, bubble);
      pendingNodes.push(bubble);
    });
    for (const [key, node] of pendingCache)
      if (!pendingKeys.has(key)) {
        node.remove();
        pendingCache.delete(key);
      }
    pendingNodes.forEach((node, i) => {
      if (pendingContainer.children[i] !== node)
        pendingContainer.insertBefore(node, pendingContainer.children[i] ?? null);
    });
    status.replaceChildren();
    const unavailable =
      next.availability && (next.started ? !next.availability.can_send : !next.availability.can_start);
    if (next.status || unavailable) {
      renderFormatted(status, next.status || settings.unavailable_message);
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
  const fileHeading = element(doc, "div", undefined, { class: "wc-file-heading" });
  const selectedCount = element(doc, "strong", "");
  const all = element(doc, "button", "Send files", { type: "button" });
  all.addEventListener("click", () => uploads?.startAll());
  fileHeading.append(selectedCount, all);
  filesArea.append(fileHeading);
  const fileCache = new Map<
    string,
    {
      row: HTMLElement;
      caption?: HTMLInputElement;
      label: HTMLElement;
      progress: HTMLProgressElement;
      send: HTMLButtonElement;
      cancel: HTMLButtonElement;
    }
  >();
  const fileRows = () => {
    const tasks = uploads?.tasks ?? [];
    filesArea.hidden = !tasks.length;
    const selected = tasks.filter((t) => t.state === "selected").length;
    const countLabel = selected + " selected · " + tasks.length + " in tray";
    if (selectedCount.textContent !== countLabel) selectedCount.textContent = countLabel;
    all.disabled = selected === 0;
    const ids = new Set(tasks.map((t) => t.id));
    for (const [id, cached] of fileCache)
      if (!ids.has(id)) {
        cached.row.remove();
        fileCache.delete(id);
      }
    const create = (task: UploadTask) => {
      const row = element(doc, "div", undefined, { class: "wc-file-row", "data-upload-id": task.id });
      const title = element(doc, "div", undefined, { class: "wc-file-title" });
      title.append(
        element(doc, "strong", task.filename, { dir: "auto" }),
        element(doc, "small", Math.ceil(task.size / 1024) + " KB", { class: "wc-meta" }),
      );
      row.append(title);
      let caption: HTMLInputElement | undefined;
      if (["image", "document", "video"].includes(task.kind)) {
        caption = element(doc, "input", undefined, {
          maxlength: "1024",
          placeholder: "Add a caption (optional)",
          "aria-label": "Caption for " + task.filename,
          dir: "auto",
        });
        caption.value = task.caption;
        caption.addEventListener("input", () => {
          if (task.frozenCaption === undefined && caption) task.caption = caption.value;
        });
        row.append(caption);
      }
      const label = element(doc, "small", "", { role: "status", class: "wc-meta" });
      const progress = element(doc, "progress", undefined, {
        max: "100",
        value: "0",
        "aria-label": "Upload progress for " + task.filename,
      });
      const actions = element(doc, "div", undefined, { class: "wc-file-actions" });
      const send = element(doc, "button", "Send file", { type: "button" });
      send.addEventListener("click", () => uploads?.start(task));
      const cancel = element(doc, "button", "Remove file", { type: "button" });
      cancel.addEventListener("click", () => uploads?.cancel(task));
      actions.append(send, cancel);
      row.append(label, progress, actions);
      const entry = { row, caption, label, progress, send, cancel };
      fileCache.set(task.id, entry);
      filesArea.append(row);
      return entry;
    };
    for (const task of tasks) {
      const entry = fileCache.get(task.id) ?? create(task);
      if (entry.caption) {
        entry.caption.readOnly = task.frozenCaption !== undefined;
        if (entry.caption.readOnly)
          entry.caption.title = "Caption locked to this send. Remove and select a new file to change it.";
        if (task.frozenCaption !== undefined && entry.caption.value !== task.frozenCaption)
          entry.caption.value = task.frozenCaption;
      }
      const label =
        task.state === "checking"
          ? "Checking file…"
          : task.state === "uploading"
            ? "Uploading file…"
            : task.state === "sending"
              ? "Sending…"
              : task.state === "failed"
                ? (task.error ?? "Not sent")
                : task.state === "queued"
                  ? "Waiting…"
                  : (task.error ?? "Ready to upload");
      if (entry.label.textContent !== label) entry.label.textContent = label;
      entry.progress.hidden = task.state !== "uploading";
      entry.progress.value = task.progress;
      entry.send.hidden = !["selected", "failed"].includes(task.state) || !!task.terminal;
      const sendLabel = task.state === "failed" ? "Retry file" : "Send file";
      if (entry.send.textContent !== sendLabel) entry.send.textContent = sendLabel;
      entry.cancel.hidden = task.state === "sending";
    }
  };
  const uploads =
    options.api && session
      ? new UploadQueue({
          api: options.api,
          win,
          secret: () => session.authorizedSecret,
          enabled: () => !!(view?.started && view.availability?.can_upload && settings.features.file_uploads),
          context: () => pageContext(win),
          send: (body, owner) => session.sendAction(body, owner),
          change: fileRows,
        })
      : undefined;
  chooseFiles.addEventListener("click", () => {
    attachMenu.open = false;
    fileInput.click();
  });
  fileInput.addEventListener("change", () => {
    const error = uploads?.add(Array.from(fileInput.files ?? []));
    fileInput.value = "";
    if (error) actionStatus.textContent = error;
  });
  voiceControl.addEventListener("click", () => {
    attachMenu.open = false;
    clearCapture();
    const owner = session?.authorizedSecret;
    if (!owner || !shown) return;
    captureKind = "voice";
    const generation = captureGeneration;
    captureArea.hidden = false;
    const stop = element(doc, "button", "Stop recording", { type: "button" }),
      discard = element(doc, "button", "Discard", { type: "button" });
    captureArea.append(element(doc, "p", "Recording voice note…", { role: "status" }), stop, discard);
    stop.addEventListener("click", () => recording?.stop());
    discard.addEventListener("click", clearCapture);
    recording = new VoiceRecorder(
      win,
      (file) => {
        if (!captureActive(generation, owner)) return;
        recording = undefined;
        captureArea.replaceChildren();
        captureArea.hidden = false;
        previewUrl = URL.createObjectURL(file);
        const player = element(doc, "audio", undefined, {
          src: previewUrl,
          controls: "",
          "aria-label": "Preview voice note",
        });
        const use = element(doc, "button", "Send voice note", { type: "button" });
        const remove = element(doc, "button", "Discard", { type: "button" });
        captureArea.append(player, use, remove);
        use.addEventListener("click", () => {
          if (!captureActive(generation, owner)) return;
          const error = uploads?.addVoice(file);
          if (error) actionStatus.textContent = error;
          clearCapture();
        });
        remove.addEventListener("click", clearCapture);
      },
      (message) => {
        if (!captureActive(generation, owner)) return;
        recording = undefined;
        clearCapture();
        actionStatus.textContent = message;
      },
    );
    void recording.start();
  });
  locationControl.addEventListener("click", () => {
    attachMenu.open = false;
    clearCapture();
    const owner = session?.authorizedSecret;
    if (!owner || !shown || !view?.availability?.can_send || !win.navigator.geolocation) {
      actionStatus.textContent = "Location is unavailable in this browser.";
      return;
    }
    captureKind = "location";
    const generation = captureGeneration;
    captureArea.hidden = false;
    const locating = element(doc, "p", "Finding location…", { role: "status" });
    const cancelLookup = element(doc, "button", "Cancel", { type: "button" });
    cancelLookup.addEventListener("click", clearCapture);
    captureArea.append(locating, cancelLookup);
    win.navigator.geolocation.getCurrentPosition(
      (position) => {
        if (!captureActive(generation, owner)) return;
        captureArea.replaceChildren();
        captureArea.hidden = false;
        const latitude = position.coords.latitude,
          longitude = position.coords.longitude;
        captureArea.append(
          element(doc, "p", "Share this location?", { dir: "auto" }),
          locationMap(doc, latitude, longitude),
          element(doc, "small", latitude.toFixed(5) + ", " + longitude.toFixed(5), { class: "wc-meta" }),
        );
        const confirm = element(doc, "button", "Send location", { type: "button" }),
          cancel = element(doc, "button", "Cancel", { type: "button" });
        confirm.addEventListener("click", () => {
          if (!captureActive(generation, owner)) return;
          void sendAction({ type: "location", location: { latitude, longitude } });
          clearCapture();
        });
        cancel.addEventListener("click", clearCapture);
        captureArea.append(confirm, cancel);
      },
      () => {
        if (!captureActive(generation, owner)) return;
        clearCapture();
        actionStatus.textContent = "Location access was denied or unavailable. You can still send text.";
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 },
    );
  });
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
      clearCapture();
      for (const item of cache.values()) item.rendered.suspend?.();
      menu.open = false;
      attachMenu.open = false;
      root.hidden = true;
      session?.hide();
    },
    destroy() {
      disposed = true;
      uploads?.clear();
      clearCapture();
      disposeRows();
      session?.destroy();
      void audio?.close().catch(() => {});
      style.remove();
      root.remove();
    },
  };
}
