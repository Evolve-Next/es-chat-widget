import type { WebchatApi } from "./api";
import type { InteractionState, Outgoing, PublicMessage, RecoverySnapshot } from "./contract";
import { element, safeLink } from "./dom";
import { renderFormatted } from "./format";

type ActionHandler = (body: Omit<Outgoing, "client_message_id">) => Promise<boolean> | void;
type Option = { id: string; title: string; description?: string; date?: string };
export interface MessageMedia {
  id: string;
  filename?: string;
  caption?: string;
  content_type: string;
  size: number;
  duration_seconds?: number;
  voice?: boolean;
  thumbnail_id?: string | null;
  playback_id?: string | null;
}
const options = (value: unknown): Option[] =>
  Array.isArray(value)
    ? value.filter((x): x is Option => !!x && typeof x.id === "string" && typeof x.title === "string")
    : [];
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const string = (v: unknown) => (typeof v === "string" ? v : "");
const link = (target: HTMLElement, label: string, url: unknown) => {
  const href = safeLink(string(url), ["https:", "http:", "mailto:", "tel:"]);
  if (!href) return;
  target.append(
    element(target.ownerDocument, "a", label, {
      href,
      target: "_blank",
      rel: "noopener noreferrer",
      class: "wc-action-link",
    }),
  );
};

export function renderInteraction(
  target: HTMLElement,
  message: PublicMessage,
  choose: ActionHandler,
  state: InteractionState | null | undefined = message.interaction,
) {
  const doc = target.ownerDocument,
    interactive = record(message.interactive),
    action = record(interactive.action);
  const type = string(interactive.type);
  if (message.sender === "visitor") {
    const selected = record(interactive[type]);
    target.append(element(doc, "span", string(selected.title) || "Selection received", { dir: "auto" }));
    return;
  }
  const body = record(interactive.body);
  if (body.text) renderFormatted(target, string(body.text));
  const choices = element(doc, "div", undefined, { class: "wc-interactions" });
  target.append(choices);
  const replyType =
    type === "button"
      ? "button_reply"
      : type === "list"
        ? "list_reply"
        : type === "date_picker"
          ? "date_reply"
          : "csat_reply";
  const buttons: HTMLButtonElement[] = [];
  const add = (parent: HTMLElement, opt: Option) => {
    const selected = state?.selected_option_id === opt.id;
    const b = element(doc, "button", opt.title, {
      type: "button",
      "aria-pressed": String(selected),
      dir: "auto",
      class: "wc-choice",
    });
    if (opt.description) b.append(element(doc, "small", opt.description, { dir: "auto" }));
    b.disabled = state?.state !== "pending";
    buttons.push(b);
    b.addEventListener("click", () => {
      if (b.disabled) return;
      buttons.forEach((x) => (x.disabled = true));
      void Promise.resolve(
        choose({
          type: "interactive",
          reply_to: message.id,
          interactive: { type: replyType, [replyType]: { id: opt.id } },
        }),
      ).then((ok) => {
        if (ok === false) buttons.forEach((x) => (x.disabled = false));
        else b.setAttribute("aria-pressed", "true");
      });
    });
    parent.append(b);
  };
  if (type === "cta_url") {
    const params = record(action.parameters);
    link(choices, string(params.display_text), params.url);
    return;
  }
  if (type === "button") {
    const buttons = Array.isArray(action.buttons) ? action.buttons.map((b) => record(b).reply) : [];
    const offered = options(buttons);
    if (offered.length <= 3) offered.forEach((o) => add(choices, o));
    else choices.textContent = "This message cannot be displayed. Please refresh the chat.";
  } else if (type === "list") {
    const sections = Array.isArray(action.sections) ? action.sections.map(record) : [];
    const total = sections.reduce((n, s) => n + options(s.rows).length, 0);
    if (total > 10) {
      choices.textContent = "This message cannot be displayed. Please refresh the chat.";
      return;
    }
    const details = element(doc, "details", undefined, { class: "wc-list" });
    details.append(element(doc, "summary", string(action.button) || "Choose"));
    sections.forEach((section) => {
      if (section.title) details.append(element(doc, "h4", string(section.title)));
      options(section.rows).forEach((o) => add(details, o));
    });
    choices.append(details);
  } else if (type === "date_picker") {
    const dates = options(action.dates);
    const months = new Map<string, HTMLElement>();
    const grid = element(doc, "div", undefined, { class: "wc-date-picker" });
    choices.append(grid);
    if (action.time_zone) grid.append(element(doc, "small", string(action.time_zone), { class: "wc-meta" }));
    dates.forEach((o) => {
      if (!o.date || !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) return;
      const month = o.date.slice(0, 7);
      let section = months.get(month);
      if (!section) {
        section = element(doc, "div", undefined, { class: "wc-date-month" });
        section.append(
          element(
            doc,
            "h4",
            new Date(month + "-01T00:00:00Z").toLocaleDateString(undefined, {
              month: "long",
              year: "numeric",
              timeZone: "UTC",
            }),
          ),
        );
        grid.append(section);
        months.set(month, section);
      }
      add(section, o);
    });
  } else if (type === "csat") {
    const offered = options(action.options);
    if (offered.length <= 5) offered.forEach((o) => add(choices, o));
    else choices.textContent = "This message cannot be displayed. Please refresh the chat.";
  } else choices.textContent = "This message cannot be displayed. Please refresh the chat.";
  if (state?.state === "selected")
    choices.append(element(doc, "small", "Selected: " + (state.selected_title ?? ""), { class: "wc-selected" }));
  else if (state?.state === "obsolete")
    choices.append(element(doc, "small", "These options are no longer available.", { class: "wc-meta" }));
}

const prettySize = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1024 * 1024
      ? Math.round(bytes / 1024) + " KB"
      : (bytes / (1024 * 1024)).toFixed(1) + " MB";
const duration = (s: number | undefined) =>
  s === undefined ? "" : Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
interface RenderOptions {
  api: WebchatApi;
  secret: () => string | null;
  send: ActionHandler;
  snapshot?: RecoverySnapshot;
  react: boolean;
}
export interface RenderedMessage {
  node: HTMLElement;
  destroy(): void;
}
export function renderPublicMessage(doc: Document, message: PublicMessage, opts: RenderOptions): RenderedMessage {
  const bubble = element(doc, "div", undefined, {
    class: "wc-bubble " + (message.sender === "visitor" ? "wc-visitor" : "wc-business"),
    dir: "auto",
    "data-message-id": message.id,
  });
  const objectUrls = new Set<string>();
  let alive = true;
  const media = record(message[message.type]) as unknown as MessageMedia;
  const currentSecret = opts.secret();
  const fileError = () => {
    if (alive && !bubble.querySelector(".wc-file-error"))
      bubble.append(
        element(doc, "small", "This attachment is no longer available.", {
          class: "wc-meta wc-file-error",
          role: "status",
        }),
      );
  };
  const fetchUrl = async (id: string, mime: string) => {
    if (!currentSecret || opts.secret() !== currentSecret) throw new Error("Conversation changed");
    const blob = await opts.api.file(id, currentSecret);
    if (!alive || opts.secret() !== currentSecret) throw new Error("Conversation changed");
    // A fetched object is data, never HTML or a public storage URL.
    const type = blob.type && blob.type !== "application/octet-stream" ? blob.type : mime;
    if (
      !/^(?:image\/(?:jpeg|png|webp|gif|heic|heif)|video\/(?:mp4|quicktime|webm)|audio\/(?:mpeg|mp3|aac|mp4|ogg|wav|x-wav|webm|x-m4a)|application\/(?:pdf|ogg|vnd\.openxmlformats-officedocument\.[a-z]+\.[a-z]+|vnd\.ms-excel)|text\/(?:plain|csv))$/i.test(
        type,
      )
    )
      throw new Error("Unsafe media");
    const url = URL.createObjectURL(new Blob([blob], { type }));
    objectUrls.add(url);
    return url;
  };
  const appendCaption = () => {
    if (media.caption) {
      const caption = element(doc, "p", undefined, { class: "wc-caption" });
      renderFormatted(caption, media.caption);
      bubble.append(caption);
    }
  };
  const attach = (): void => {
    if (!media?.id || typeof media.size !== "number") {
      fileError();
      return;
    }
    const box = element(doc, "div", undefined, { class: "wc-media-card" });
    bubble.append(box);
    if (message.type === "image") {
      const preview = element(doc, "button", undefined, {
        type: "button",
        class: "wc-media-preview",
        "aria-label": "Open image preview",
      });
      const img = element(doc, "img", undefined, { alt: "Attachment", loading: "lazy" });
      preview.append(img);
      box.append(preview);
      void fetchUrl(media.thumbnail_id ?? media.id, media.content_type)
        .catch((error) =>
          media.thumbnail_id && media.thumbnail_id !== media.id
            ? fetchUrl(media.id, media.content_type)
            : Promise.reject(error),
        )
        .then((url) => {
          img.src = url;
        })
        .catch(fileError);
      preview.addEventListener("click", () => {
        void fetchUrl(media.id, media.content_type)
          .then((url) => {
            const dialog = element(doc, "dialog", undefined, { class: "wc-lightbox", "aria-label": "Image preview" });
            const close = element(doc, "button", "Close", { type: "button" });
            const full = element(doc, "img", undefined, { src: url, alt: "Full size attachment" });
            close.addEventListener("click", () => dialog.close());
            dialog.addEventListener("close", () => dialog.remove(), { once: true });
            dialog.addEventListener("keydown", (e) => {
              if (e.key === "Escape") e.stopPropagation();
            });
            dialog.append(close, full);
            bubble.append(dialog);
            dialog.showModal();
          })
          .catch(fileError);
      });
    } else if (message.type === "video" || message.type === "audio") {
      const player = element(doc, message.type, undefined, {
        controls: "",
        preload: "metadata",
        "aria-label": media.voice ? "Voice note" : message.type + " attachment",
      });
      box.append(
        player,
        element(
          doc,
          "small",
          (media.voice ? "Voice note · " : "") + duration(media.duration_seconds) + " · " + prettySize(media.size),
          { class: "wc-meta" },
        ),
      );
      void fetchUrl(media.playback_id ?? media.id, media.content_type)
        .then((url) => {
          player.src = url;
        })
        .catch(fileError);
      if (player instanceof HTMLVideoElement && media.thumbnail_id)
        void fetchUrl(media.thumbnail_id, "image/jpeg")
          .then((url) => (player.poster = url))
          .catch(() => {});
    } else {
      const filename = media.filename ?? "Document";
      const button = element(doc, "button", undefined, {
        class: "wc-document",
        type: "button",
        "aria-label": "Download " + filename,
      });
      button.append(
        element(doc, "span", (filename.split(".").at(-1) ?? "File").slice(0, 5).toUpperCase(), { class: "wc-docmark" }),
      );
      const info = element(doc, "span", undefined, { class: "wc-document-info" });
      info.append(
        element(doc, "strong", filename, { dir: "auto" }),
        element(doc, "small", prettySize(media.size) + " · " + media.content_type, { class: "wc-meta" }),
      );
      button.append(info, element(doc, "span", "↓", { "aria-hidden": "true" }));
      box.append(button);
      button.addEventListener(
        "click",
        () =>
          void fetchUrl(media.id, media.content_type)
            .then((url) => {
              const a = element(doc, "a", undefined, { href: url, download: filename.replace(/[\\/]/g, "_") });
              a.click();
            })
            .catch(fileError),
      );
    }
    appendCaption();
  };
  if (message.type === "text") renderFormatted(bubble, message.text?.body ?? "");
  else if (message.type === "interactive") {
    const state =
      opts.snapshot?.interactions.find(
        (i) => i.message_id === message.id || i.interaction.interaction_id === message.interaction?.interaction_id,
      )?.interaction ?? message.interaction;
    renderInteraction(bubble, message, opts.send, state);
  } else if (["image", "video", "audio", "document"].includes(message.type)) attach();
  else if (message.type === "location") {
    const d = record(message.location),
      lat = Number(d.latitude),
      lon = Number(d.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
      bubble.textContent = "This message cannot be displayed. Please refresh the chat.";
    else {
      const card = element(doc, "div", undefined, { class: "wc-location" });
      card.append(
        element(doc, "span", "⌖", { class: "wc-location-pin", "aria-hidden": "true" }),
        element(doc, "strong", string(d.name) || "Shared location", { dir: "auto" }),
        element(doc, "small", string(d.address) || lat.toFixed(5) + ", " + lon.toFixed(5), { dir: "auto" }),
      );
      link(
        card,
        "Open in Maps",
        "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(lat + "," + lon),
      );
      bubble.append(card);
    }
  } else bubble.textContent = "This message cannot be displayed. Please refresh the chat.";
  const reaction = opts.snapshot?.reactions.find((r) => r.message_id === message.id);
  if (reaction?.visitor || reaction?.business)
    bubble.append(
      element(doc, "span", [reaction.visitor, reaction.business].filter(Boolean).join(" "), {
        class: "wc-reactions",
        "aria-label": "Reactions",
      }),
    );
  if (message.sender === "business" && opts.react) {
    const details = element(doc, "details", undefined, { class: "wc-reaction-picker" });
    details.append(element(doc, "summary", "React", { "aria-label": "React to message" }));
    ["👍", "❤️", "😂", "😮", "😢", "🙏"].forEach((emoji) => {
      const b = element(doc, "button", emoji, {
        type: "button",
        "aria-label": "React " + emoji,
        "aria-pressed": String(reaction?.visitor === emoji),
      });
      b.addEventListener("click", () => {
        details.open = false;
        void opts.send({
          type: "reaction",
          reaction: { message_id: message.id, emoji: reaction?.visitor === emoji ? "" : emoji },
        });
      });
      details.append(b);
    });
    bubble.append(details);
  }
  return {
    node: bubble,
    destroy() {
      alive = false;
      for (const url of objectUrls) URL.revokeObjectURL(url);
      bubble.remove();
    },
  };
}
