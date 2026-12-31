import { h } from "../../core/dom";
import { MIC_PATH } from "../icons";
import type { Upload, Uploads } from "../media";
import { MEDIA_TEXT, uploadProblem } from "../media";
import { APP_TEXT } from "../strings";
import { captionOf, fileLine } from "./attachment";
import { activeIn, button, glyph, momentText } from "./ui";

/** The Visitor's files on their way, below the messages. A file that arrived is a message, and not here any more. */
export interface UploadList {
  element: HTMLElement;
  /** Pictures to show with these uploads, as `blob:` addresses. This list revokes them. */
  addPictures(pictures: Map<string, string>): void;
  /** @returns whether there is something new to see */
  update(): boolean;
  destroy(): void;
}

interface Row {
  element: HTMLElement;
  bar: HTMLElement;
  meta: HTMLElement;
  shown: Upload | null;
}

export const createUploadList = (options: {
  uploads: Pick<Uploads, "getState" | "subscribe" | "retry" | "cancel" | "dismissUnsent">;
  /** Rows came, went or changed their size. */
  onChange(): void;
  /** Focus was on something that is gone. */
  focusHome(): void;
  say(text: string): void;
}): UploadList => {
  const { uploads, say } = options;
  const rows = new Map<string, Row>();
  const pictures = new Map<string, string>();
  const list = h("div", { className: "messages" });
  const unsentText = h("p");
  const unsent = h("div", { className: "card unsent" }, [
    unsentText,
    h("div", { className: "actions" }, [button("button", APP_TEXT.endedSeen, () => uploads.dismissUnsent())]),
  ]);
  const element = h("div", { className: "uploads" }, [list, unsent]);
  element.hidden = unsent.hidden = true;

  const create = ({ name, size, caption, isVoice, kind }: Upload): Row => {
    const line = fileLine(isVoice ? APP_TEXT.voice : name, size, APP_TEXT[kind]);
    if (isVoice) line[0]!.replaceChildren(glyph(MIC_PATH));
    const bar = h("div", {
      className: "progress",
      attrs: { role: "progressbar", "aria-label": `${MEDIA_TEXT.uploading}: ${name}`, "aria-valuemax": "100" },
    });
    const meta = h("div", { className: "meta" });
    const row = h("div", { className: "message visitor upload" }, [
      h("span", { className: "sr-only", text: `${APP_TEXT.you}: ` }),
      h("div", { className: "bubble" }, [
        h("div", { className: "file", attrs: { lang: "en" } }, line),
        bar,
        ...captionOf(caption),
      ]),
      meta,
    ]);
    return { element: row, bar, meta, shown: null };
  };

  const statusOf = ({ state, progress }: Upload): string => {
    const { pausedUntil } = uploads.getState();
    if (state === "uploading") return `${MEDIA_TEXT.uploading} ${Math.round(progress * 100)}%`;
    if (state === "checking") return MEDIA_TEXT.checking;
    return pausedUntil ? APP_TEXT.waitingUntil(momentText(pausedUntil)) : MEDIA_TEXT.waiting;
  };
  const problemOf = ({ failure, retryAt, kind }: Upload) =>
    `${uploadProblem(failure ?? "", kind)}${retryAt ? ` ${APP_TEXT.retryAfter(momentText(retryAt))}` : ""}`;

  const drawRow = (row: Row, upload: Upload) => {
    const { key, name, state, progress, canRetry, retryAt } = upload;
    const { bar, meta, shown } = row;
    const percent = String(Math.round(progress * 100));
    bar.hidden = state !== "uploading";
    bar.setAttribute("aria-valuenow", percent);
    bar.style.setProperty("--done", `${percent}%`);
    if (shown && shown.state === state && shown.failure === upload.failure) {
      if (state !== "failed") meta.firstElementChild!.textContent = statusOf(upload);
    } else {
      const hadFocus = meta.contains(activeIn(meta));
      const isFailed = state === "failed";
      const again = button("text-button retry", APP_TEXT.retry, () => {
        // Before that the API would only refuse it again
        if (retryAt && Date.now() < retryAt) say(problemOf(upload));
        else uploads.retry(key);
      });
      const cancel = button("text-button", isFailed ? APP_TEXT.remove : APP_TEXT.cancel, () => uploads.cancel(key));
      cancel.setAttribute("aria-label", `${cancel.textContent}: ${name}`);
      again.setAttribute("aria-label", `${APP_TEXT.retry}: ${name}`);
      meta.replaceChildren(
        h("span", {
          className: isFailed ? "failure" : "status",
          text: isFailed ? problemOf(upload) : statusOf(upload),
        }),
        ...(isFailed && canRetry ? [again] : []),
        cancel,
      );
      if (hadFocus) meta.querySelector("button")!.focus({ preventScroll: true });
      if (isFailed) say(`${name}: ${problemOf(upload)}`);
      else if (state === "checking") say(MEDIA_TEXT.checking);
    }
    row.shown = upload;
  };

  let count = 0;
  let isNews = false;
  /** @returns whether something came, went or changed its size */
  const draw = (): boolean => {
    const state = uploads.getState();
    let isChanged = false;
    const keys = new Set(state.items.map(({ key }) => key));
    const hadFocus = element.contains(activeIn(element));
    for (const [key, { element: row }] of rows) {
      if (keys.has(key)) continue;
      row.remove();
      rows.delete(key);
      isChanged = true;
      const picture = pictures.get(key);
      if (picture) URL.revokeObjectURL(picture);
      pictures.delete(key);
    }
    for (const upload of state.items) {
      let row = rows.get(upload.key);
      if (!row) {
        rows.set(upload.key, (row = create(upload)));
        list.append(row.element);
        isNews = true;
      }
      if (row.shown === upload && upload.state !== "waiting") continue;
      isChanged ||= row.shown?.state !== upload.state;
      drawRow(row, upload);
    }
    if (state.unsent !== count) {
      count = state.unsent;
      unsent.hidden = !count;
      unsentText.textContent = count ? `${MEDIA_TEXT.unsent(count)}.` : "";
      if (count) say(unsentText.textContent);
      isNews ||= count > 0;
      isChanged = true;
    }
    element.hidden = !state.items.length && !count;
    if (hadFocus && !element.contains(activeIn(element))) options.focusHome();
    return isChanged;
  };
  const stop = uploads.subscribe(() => {
    if (draw()) options.onChange();
  });

  return {
    element,
    addPictures(more) {
      for (const [key, url] of more) {
        // The upload announced its row already
        const place = rows.get(key)?.element.querySelector(".file-icon");
        if (!place) {
          URL.revokeObjectURL(url);
          continue;
        }
        pictures.set(key, url);
        const image = h("img", { attrs: { src: url, alt: "" } });
        image.addEventListener("load", () => place.replaceChildren(image));
      }
    },
    update() {
      draw();
      const wasNews = isNews;
      isNews = false;
      return wasNews;
    },
    destroy() {
      stop();
      for (const url of pictures.values()) URL.revokeObjectURL(url);
    },
  };
};
