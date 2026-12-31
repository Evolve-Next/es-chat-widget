/**
 * How each kind of message looks inside its bubble: one entry of the renderers per type of `Content`. This is the only
 * place that turns message content into elements.
 */
import { h } from "../../core/dom";
import type { Actions } from "../actions";
import { choiceTitle, safeLink } from "../actions";
import type { ChatItem, ConversationState } from "../conversation";
import { FILE_PATH, MIC_PATH, PHOTO_PATH, PLAY_PATH } from "../icons";
import type { Files } from "../media";
import { APP_TEXT } from "../strings";
import { captionOf, createAttachments } from "./attachment";
import { formatted } from "./format";
import type { Overlay } from "./overlay";
import { coordinates, locationCard } from "./place";
import { createPrompt } from "./prompt";
import type { Shown } from "./shown";
import { glyph, newTabNote } from "./ui";

type ShownContent = ChatItem["content"];
type Type = ShownContent["type"];
/** The content of one type. Some of them share a shape, which `Extract` does not take apart. */
type Of<T extends Type, C = ShownContent> = C extends { type: Type } ? (T extends C["type"] ? C : never) : never;
type Renderer<T extends Type> = (content: Of<T>, item: ChatItem) => Shown;

export interface ContentOptions {
  files: Files;
  actions: Pick<Actions, "choice" | "choose">;
  /** For a picture on the whole screen. */
  viewer: Overlay;
  /** For a list or a calendar, over the chat. */
  sheet: Overlay;
  getState(): Pick<ConversationState, "items">;
  say(text: string): void;
}

const line = (text: string | null | undefined, className = ""): Node[] =>
  text ? [h("p", { className, attrs: { dir: "auto" } }, formatted(text))] : [];
const words = (text: string): Shown => ({ nodes: [document.createTextNode(text)] });

/** A file whose message is on its way. The file itself comes with the accepted message. */
const sentFile = (label: string, path: string, caption?: string, name?: string): Shown => ({
  nodes: [
    h("div", { className: "file", attrs: { lang: "en" } }, [
      h("span", { className: "file-icon" }, [glyph(path)]),
      h("span", { className: "file-name", attrs: { dir: "auto" }, text: name ?? label }),
    ]),
    ...captionOf(caption),
  ],
});

/** @returns draws a message, whatever its type */
export const createContent = (options: ContentOptions): ((item: ChatItem) => Shown) => {
  const attachments = createAttachments(options);

  const outgoing: Renderer<"outgoing"> = ({ submission }, item) => {
    switch (submission.type) {
      case "text":
        return { nodes: formatted(submission.text.body) };
      case "reaction":
        return words(submission.reaction.emoji);
      case "interactive":
        return words(choiceTitle(options.getState() as ConversationState, item) ?? APP_TEXT.answer);
      case "image":
        return sentFile(APP_TEXT.image, PHOTO_PATH, submission.image.caption);
      case "video":
        return sentFile(APP_TEXT.video, PLAY_PATH, submission.video.caption);
      case "audio":
        return submission.audio.voice ? sentFile(APP_TEXT.voice, MIC_PATH) : sentFile(APP_TEXT.audio, PLAY_PATH);
      case "document":
        return sentFile(APP_TEXT.document, FILE_PATH, submission.document.caption, submission.document.filename);
      case "location":
        return { nodes: locationCard(submission.location) };
    }
  };

  const renderers: { [T in Type]: Renderer<T> } = {
    text: ({ text }) => ({ nodes: formatted(text) }),
    image: ({ media }, item) => attachments.image(media, item.key),
    video: ({ media }) => attachments.video(media),
    audio: ({ media }) => attachments.audio(media),
    document: ({ media }) => attachments.document(media),
    location: (place) => ({
      nodes: locationCard(place),
      heard: [APP_TEXT.location, place.name, place.address || coordinates(place)].filter(Boolean).join(": "),
    }),
    prompt: (content, item) => createPrompt(item, content, options),
    link({ header, body, footer, label, url }) {
      const href = safeLink(url);
      const attrs = { dir: "auto" };
      const text = h("span", { attrs, text: label });
      const link = href
        ? h("a", { className: "option", attrs: { href, target: "_blank", rel: "noopener noreferrer" } }, [
            text,
            newTabNote(),
          ])
        : h("p", {}, [text]);
      return { nodes: [...line(header, "prompt-header"), ...line(body), link, ...line(footer, "prompt-footer")] };
    },
    reply: ({ title }) => words(title),
    outgoing,
    unknown() {
      console.warn("[Web chat] A message has a type that this version cannot show.");
      return words(APP_TEXT.unknown);
    },
  };

  return (item) => {
    try {
      return (renderers[item.content.type] as Renderer<Type>)(item.content as never, item);
    } catch (error) {
      // One message that cannot be drawn must not take the others with it
      console.error("[Web chat]", error);
      return words(APP_TEXT.unknown);
    }
  };
};
