/** How a file in a message looks: a picture, a video, a sound or a document, and what to say when it does not come. */
import { h } from "../../core/dom";
import type { Media as MediaContent } from "../conversation/message";
import { DOWNLOAD_PATH, FILE_PATH, PHOTO_PATH, PLAY_PATH } from "../icons";
import type { Files, FileView } from "../media";
import { MEDIA_TEXT, safeFileName } from "../media";
import { APP_TEXT } from "../strings";
import { formatted } from "./format";
import type { Overlay } from "./overlay";
import { createPlayer } from "./player";
import type { Shown } from "./shown";
import { activeIn, button, glyph, iconButton, save, sizeText, timeText } from "./ui";

export type FileType = "image" | "video" | "audio" | "document";

/** Shapes from a tall phone picture to a wide banner; anything beyond is cut to these. */
const TALLEST = 3 / 4;
const WIDEST = 2;

const shapeOf = ({ width, height }: MediaContent, usual: number) =>
  String(width && height ? Math.min(Math.max(width / height, TALLEST), WIDEST) : usual);

export const captionOf = (text: string | null | undefined): Node[] =>
  text ? [h("p", { className: "caption", attrs: { dir: "auto", lang: "" } }, formatted(text))] : [];

/** The icon, name, type and size of a file. */
export const fileLine = (name: string, size: number | null, kind: string = APP_TEXT.document) => {
  const ending = /\.([^.]+)$/.exec(name)?.[1]?.toUpperCase() ?? "";
  const facts = [ending, size === null ? "" : sizeText(size)].filter(Boolean).join(" · ");
  return [
    h("span", { className: "file-icon" }, [glyph(FILE_PATH)]),
    h("span", { className: "file-words" }, [
      h("span", { className: "sr-only", text: `${kind}: ` }),
      h("span", { className: "file-name", attrs: { dir: "auto" }, text: name }),
      h("span", { className: "file-facts", text: facts }),
    ]),
  ];
};

const card = (nodes: Node[]) => h("div", { className: "file", attrs: { lang: "en" } }, nodes);

/** Shows something else in `place`. If focus was on what goes, it moves on to what comes. */
const swap = (place: HTMLElement, ...nodes: Node[]) => {
  const hadFocus = place.contains(activeIn(place));
  place.replaceChildren(...nodes);
  if (!hadFocus) return;
  const next = place.querySelector<HTMLElement>("button, video");
  if (!next) place.tabIndex = -1;
  (next ?? place).focus({ preventScroll: true });
};

/** Runs `run` once, when `element` comes into view. @returns ends the wait */
const whenInView = (element: Element, run: () => void) => {
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
    observer.disconnect();
    run();
  });
  observer.observe(element);
  return () => observer.disconnect();
};

export const createAttachments = (options: { files: Files; viewer: Overlay; say(text: string): void }) => {
  const { files, viewer, say } = options;
  /** Keeps looking at one file at a time. */
  const watcher = () => {
    let stop = () => {};
    return {
      see(file: { id: string; available: boolean }, listener: (view: FileView) => void) {
        stop();
        stop = () => {};
        const end = files.view(file, listener);
        stop = end;
      },
      close: () => stop(),
    };
  };

  const unavailable = () => h("p", { className: "file-gone", attrs: { lang: "en" }, text: MEDIA_TEXT.fileUnavailable });

  /** "Could not be loaded", with a way to try again. */
  const failed = (id: string) =>
    h("div", { className: "file-gone", attrs: { lang: "en" } }, [
      h("p", { text: MEDIA_TEXT.fileFailed }),
      button("text-button", APP_TEXT.retry, () => files.retry(id)),
    ]);

  const document_ = (media: MediaContent, kind?: string): Shown => {
    const name = safeFileName(media.filename, media.mimeType);
    const watch = watcher();
    const place = h("div");
    const problem = h("p", { className: "file-problem" });
    const line = fileLine(name, media.size, kind);
    let view: FileView | null = null;
    const download = iconButton("icon-button", APP_TEXT.download(name), DOWNLOAD_PATH, () => {
      if (view?.state === "ready") save(view.url, name);
      else if (view?.state === "failed") files.retry(media.id);
      else if (!view) watch.see(media, show);
    });
    const show = (next: FileView) => {
      const wasWaiting = view?.state !== "ready";
      view = next;
      download.classList.toggle("busy", next.state === "loading");
      problem.textContent = next.state === "failed" ? MEDIA_TEXT.fileFailed : "";
      if (next.state === "failed") say(MEDIA_TEXT.fileFailed);
      if (next.state === "unavailable") say(MEDIA_TEXT.fileUnavailable);
      if (next.state === "ready" && wasWaiting) save(next.url, name);
      if (next.state === "unavailable") swap(place, unavailable());
    };
    place.append(media.available ? card([...line, download]) : unavailable(), problem);
    return { nodes: [place], heard: `${kind ?? APP_TEXT.document}: ${name}`, close: watch.close };
  };

  const image = (media: MediaContent): Shown => {
    const watch = watcher();
    const large = watcher();
    const place = h("div", { className: "picture" });
    place.style.aspectRatio = shapeOf(media, 4 / 3);
    let asDocument: Shown | null = null;
    let stopWaiting = () => {};
    let isViewing = false;
    const name = [APP_TEXT.image, media.caption].filter(Boolean).join(": ");

    /** Something that is no picture, or none that this browser knows: at least it can be saved. */
    const showDocument = () => {
      if (asDocument) return;
      asDocument = document_(media, APP_TEXT.image);
      place.className = "";
      place.removeAttribute("style");
      swap(place, ...asDocument.nodes);
    };
    const open = () => {
      const stage = h("div", { className: "stage" });
      const saver = iconButton("icon-button", APP_TEXT.downloadPhoto, DOWNLOAD_PATH, () => {
        if (current?.state === "ready") save(current.url, safeFileName(media.filename, media.mimeType));
      });
      let current: FileView | null = null;
      saver.hidden = true;
      viewer.open(
        {
          title: APP_TEXT.image,
          actions: [saver],
          body: [stage, ...captionOf(media.caption)],
          onClose() {
            isViewing = false;
            large.close();
          },
        },
        opener,
      );
      isViewing = true;
      large.see(media, (view) => {
        current = view;
        saver.hidden = view.state !== "ready";
        if (view.state === "loading") swap(stage, h("p", { text: APP_TEXT.loadingFile }));
        else if (view.state === "failed") swap(stage, failed(media.id));
        else if (view.state === "unavailable") swap(stage, unavailable());
        else if (view.inline === "image") {
          const picture = h("img", { attrs: { src: view.url, alt: name } });
          picture.addEventListener("error", () => swap(stage, h("p", { text: APP_TEXT.cannotShow })));
          swap(stage, picture);
        } else swap(stage, h("p", { text: APP_TEXT.cannotShow }));
      });
    };
    const opener = button("picture-open", "", open);
    opener.setAttribute("aria-label", `${APP_TEXT.viewPhoto}${media.caption ? `: ${media.caption}` : ""}`);

    /** `null`: there is no small image, but the picture itself may be fine. */
    const showPicture = (url: string | null) => {
      const picture = url && h("img", { attrs: { src: url, alt: "" } });
      if (picture) {
        picture.addEventListener("error", () => (media.previewId ? showPicture(null) : showDocument()));
      }
      opener.replaceChildren(picture || glyph(PHOTO_PATH));
      swap(place, opener);
    };
    const show = (view: FileView) => {
      const isPreview = media.previewId !== null;
      if (view.state === "loading") {
        swap(place, h("span", { className: "sr-only", text: APP_TEXT.loadingFile }));
      } else if (view.state === "ready") {
        if (view.inline === "image") showPicture(view.url);
        else if (isPreview) showPicture(null);
        else showDocument();
      } else if (isPreview) showPicture(null);
      else swap(place, view.state === "failed" ? failed(media.id) : unavailable());
      place.classList.toggle("busy", view.state === "loading");
    };
    if (media.available) {
      show({ state: "loading" });
      stopWaiting = whenInView(place, () => watch.see({ id: media.previewId ?? media.id, available: true }, show));
    } else {
      place.className = "";
      place.removeAttribute("style");
      place.append(unavailable());
    }
    return {
      nodes: [place, ...captionOf(media.caption)],
      heard: name,
      close() {
        stopWaiting();
        watch.close();
        asDocument?.close?.();
        if (isViewing) viewer.close();
      },
    };
  };

  const video = (media: MediaContent): Shown => {
    const watch = watcher();
    const poster = watcher();
    const place = h("div", { className: "picture" });
    place.style.aspectRatio = shapeOf(media, 16 / 9);
    let asDocument: Shown | null = null;
    let stopWaiting = () => {};
    let posterUrl = "";
    let player: HTMLVideoElement | null = null;
    let isWanted = false;
    const name = [APP_TEXT.video, media.caption].filter(Boolean).join(": ");
    const plain = (...nodes: Node[]) => {
      place.className = "";
      place.removeAttribute("style");
      swap(place, ...nodes);
    };
    const showDocument = () => {
      if (asDocument) return;
      asDocument = document_(media, APP_TEXT.video);
      plain(...asDocument.nodes);
    };
    const opener = button("picture-open", "", () => {
      isWanted = true;
      if (!opener.classList.contains("busy")) watch.see(media, show);
    });
    const length = media.durationSeconds === null ? "" : timeText(media.durationSeconds);
    opener.setAttribute("aria-label", [`${APP_TEXT.play}: ${name}`, length].filter(Boolean).join(", "));
    opener.append(h("span", { className: "play-sign" }, [glyph(PLAY_PATH)]));
    if (length) opener.append(h("span", { className: "length", text: length }));
    const show = (view: FileView) => {
      opener.classList.toggle("busy", view.state === "loading");
      if (view.state === "loading") swap(place, opener);
      else if (view.state === "failed") swap(place, failed(media.id));
      else if (view.state === "unavailable") swap(place, unavailable());
      else if (view.inline !== "video") showDocument();
      else {
        player = h("video", {
          attrs: {
            controls: "",
            playsinline: "",
            src: view.url,
            "aria-label": name,
            ...(posterUrl && { poster: posterUrl }),
          },
        });
        player.addEventListener("error", showDocument);
        swap(place, player);
        // Not every browser lets it start by itself after the wait. Its own controls are there
        if (isWanted) player.play().catch(() => {});
      }
    };
    if (media.available) {
      place.append(opener);
      const { previewId } = media;
      if (previewId) {
        stopWaiting = whenInView(place, () =>
          poster.see({ id: previewId, available: true }, (view) => {
            if (view.state !== "ready" || view.inline !== "image") return;
            posterUrl = view.url;
            const picture = h("img", { attrs: { src: view.url, alt: "" } });
            picture.addEventListener("error", () => picture.remove());
            opener.prepend(picture);
          }),
        );
      }
    } else plain(unavailable());
    return {
      nodes: [place, ...captionOf(media.caption)],
      heard: name,
      pause() {
        isWanted = false;
        player?.pause();
      },
      close() {
        stopWaiting();
        watch.close();
        poster.close();
        asDocument?.close?.();
      },
    };
  };

  const audio = (media: MediaContent): Shown => {
    const watch = watcher();
    const place = h("div");
    const name = media.voice ? APP_TEXT.voice : APP_TEXT.audio;
    if (!media.available) {
      place.append(unavailable());
      return { nodes: [place], heard: name };
    }
    let asDocument: Shown | null = null;
    const problem = h("p", { className: "file-problem" });
    let state: FileView["state"] | null = null;
    const player = createPlayer({
      name,
      durationSeconds: media.durationSeconds,
      onWanted() {
        if (state === "failed") files.retry(media.id);
        else if (state === null) watch.see(media, show);
      },
      onUnplayable: () => showDocument(),
    });
    const showDocument = () => {
      if (asDocument) return;
      asDocument = document_(media, name);
      swap(place, ...asDocument.nodes);
    };
    const show = (view: FileView) => {
      state = view.state;
      problem.textContent = view.state === "failed" ? MEDIA_TEXT.fileFailed : "";
      if (view.state === "failed") say(MEDIA_TEXT.fileFailed);
      if (view.state === "unavailable") say(MEDIA_TEXT.fileUnavailable);
      if (view.state === "ready" && view.inline) player.load(view.url);
      else if (view.state === "ready") showDocument();
      else if (view.state === "unavailable") swap(place, unavailable());
      if (view.state === "failed") player.reset();
    };
    const title =
      !media.voice && media.filename
        ? h("p", { className: "file-name", attrs: { dir: "auto" }, text: safeFileName(media.filename, media.mimeType) })
        : h("span", { className: "sr-only", text: name });
    place.append(h("div", { className: "file sound", attrs: { lang: "en" } }, [title, player.element]), problem);
    return {
      nodes: [place],
      heard: name,
      pause: player.stop,
      close() {
        player.stop();
        watch.close();
        asDocument?.close?.();
      },
    };
  };

  return { image, video, audio, document: (media: MediaContent): Shown => withCaption(document_(media), media) };
};

const withCaption = (shown: Shown, { caption }: MediaContent): Shown => ({
  ...shown,
  nodes: [...shown.nodes, ...captionOf(caption)],
  heard: [shown.heard, caption].filter(Boolean).join(". "),
});
