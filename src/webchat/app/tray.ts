import { h } from "../../core/dom";
import type { FileKind } from "../contract/limits";
import { FORMATS, LIMITS } from "../contract/limits";
import { CLOSE_PATH } from "../icons";
import type { Uploads } from "../media";
import { checkFiles, uploadProblem } from "../media";
import { APP_TEXT } from "../strings";
import { fileLine } from "./attachment";
import { activeIn, button, iconButton } from "./ui";
import type { WordsField } from "./words-field";
import { createWordsField } from "./words-field";

/** The files that a Visitor picked, with their captions, before they are sent. */
export interface Tray {
  element: HTMLElement;
  readonly isOpen: boolean;
  /** Opens the browser's choice of files. */
  browse(): void;
  /** Without sending anything. */
  close(): void;
  focus(): void;
}

interface Picked {
  file: File;
  kind: FileKind;
  /** `blob:` address of a picture. */
  url: string | null;
  caption: WordsField | null;
  row: HTMLElement;
}

/** Some systems know the endings, others only the types. */
const ACCEPT = [...new Set(FORMATS.flatMap(({ ending, type }) => [`.${ending}`, type]))].join(",");

export const createTray = (options: {
  uploads: Pick<Uploads, "add">;
  /** Whether the chat is still the one that the files were picked for. */
  isSameChat(): boolean;
  /** It is not: the files go nowhere. */
  onLost(): void;
  /** Sent, with the `blob:` address of each picture by the key of its upload. Whoever gets one revokes it. */
  onSent(keys: string[], pictures: Map<string, string>): void;
  /** It opened, or it is empty now. */
  onToggle(): void;
  say(text: string): void;
}): Tray => {
  const { uploads, say } = options;
  let picked: Picked[] = [];
  /** By name, and why. */
  let refused: { name: string; reason: string }[] = [];

  const input = h("input", { attrs: { type: "file", multiple: "", accept: ACCEPT } });
  input.hidden = true;
  input.addEventListener("change", () => {
    const files = [...(input.files ?? [])];
    // The same file again counts as a choice too
    input.value = "";
    if (files.length) add(files);
  });

  const list = h("ul", { className: "picked" });
  const problems = h("ul", { className: "refused" });
  const cancel = button("button", "", () => close());
  const more = button("text-button", APP_TEXT.addFiles, () => input.click());
  const send = button("button primary", "", () => submit());
  const element = h("div", { className: "tray sheet", attrs: { role: "group", "aria-label": APP_TEXT.files } }, [
    h("div", { className: "sheet-scroll" }, [list, problems]),
    more,
    h("div", { className: "actions" }, [cancel, send]),
    input,
  ]);

  const isOpen = () => picked.length > 0 || refused.length > 0;
  const draw = () => {
    list.replaceChildren(...picked.map(({ row }) => row));
    list.hidden = !picked.length;
    problems.replaceChildren(
      ...refused.map(({ name, reason }) =>
        h("li", {}, [h("bdi", { className: "file-name", text: name }), h("span", { text: uploadProblem(reason) })]),
      ),
    );
    problems.hidden = !refused.length;
    more.hidden = !picked.length || picked.length >= LIMITS.filesPerSelection;
    send.hidden = !picked.length;
    send.textContent = APP_TEXT.sendFiles(picked.length);
    cancel.textContent = picked.length ? APP_TEXT.cancel : APP_TEXT.closeOverlay;
  };
  const focus = () => (picked.length ? send : cancel).focus();

  const remove = (one: Picked) => {
    const at = picked.indexOf(one);
    if (one.url) URL.revokeObjectURL(one.url);
    picked = picked.filter((other) => other !== one);
    say(APP_TEXT.fileRemoved(one.file.name));
    if (!isOpen()) return empty();
    const hadFocus = one.row.contains(activeIn(one.row));
    draw();
    if (!hadFocus) return;
    const next = picked[Math.min(at, picked.length - 1)]?.row.querySelector<HTMLElement>(".icon-button");
    if (next) next.focus();
    else focus();
  };

  const pick = (file: File, kind: FileKind): Picked => {
    const one: Picked = { file, kind, url: null, caption: null, row: h("li") };
    const line = fileLine(file.name, file.size, APP_TEXT[kind]);
    if (kind === "image") {
      one.url = URL.createObjectURL(file);
      const picture = h("img", { attrs: { src: one.url, alt: "" } });
      // Such as HEIC, which few browsers show. The icon stays
      const icon = line[0]!;
      picture.addEventListener("load", () => icon.replaceChildren(picture));
    }
    if (kind !== "audio") {
      one.caption = createWordsField(APP_TEXT.captionFor(file.name), LIMITS.caption, say);
      one.caption.element.querySelector("textarea")!.placeholder = APP_TEXT.caption;
    }
    const remover = iconButton("icon-button", APP_TEXT.removeFile(file.name), CLOSE_PATH, () => remove(one));
    one.row.append(h("div", { className: "file" }, [...line, remover]), ...(one.caption ? [one.caption.element] : []));
    return one;
  };

  const add = (files: File[]) => {
    const wasOpen = isOpen();
    refused = [];
    // What is there already counts: a selection has five files, however often the Visitor goes back for more
    let room = LIMITS.filesPerSelection - picked.length;
    for (const file of files) {
      const { accepted, refused: no } = checkFiles([{ file }]);
      const [checked] = accepted;
      if (!checked) refused.push(...no);
      else if (room-- > 0) picked.push(pick(file, checked.kind));
      else refused.push({ name: file.name, reason: "TOO_MANY_FILES" });
    }
    draw();
    if (!wasOpen) options.onToggle();
    focus();
    if (picked.length) say(APP_TEXT.filesPicked(picked.length));
    for (const { name, reason } of refused) say(`${name}: ${uploadProblem(reason)}`);
  };

  const empty = () => {
    picked = [];
    refused = [];
    options.onToggle();
    draw();
  };
  const close = () => {
    if (!isOpen()) return;
    for (const { url } of picked) if (url) URL.revokeObjectURL(url);
    empty();
  };

  const submit = () => {
    // Another tab may have started a new chat just now, and nobody has told this one yet
    if (!options.isSameChat()) {
      close();
      return options.onLost();
    }
    if (!picked.every(({ caption }) => caption?.check() ?? true)) return;
    const { keys, refused: no } = uploads.add(
      picked.map(({ file, caption }) => ({ file, caption: caption?.value() ?? "" })),
    );
    if (!keys.length) {
      // Files were switched off a moment ago. They stay here, as nobody has them
      refused = no;
      draw();
      return say(uploadProblem(no[0]?.reason ?? ""));
    }
    // All of them went: each was checked when it was picked
    const pictures = new Map(keys.flatMap((key, index) => (picked[index]!.url ? [[key, picked[index]!.url!]] : [])));
    say(APP_TEXT.sendingFiles(keys.length));
    empty();
    options.onSent(keys, pictures);
  };

  return {
    element,
    get isOpen() {
      return isOpen();
    },
    browse: () => input.click(),
    close,
    focus,
  };
};
