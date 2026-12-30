/**
 * How each kind of message looks inside its bubble: one entry of `RENDERERS` per type of `Content`. This is the only
 * place that turns message content into elements.
 */
import { h } from "../../core/dom";
import type { ChatItem } from "../conversation";
import type { Media } from "../conversation/message";
import { APP_TEXT } from "../strings";
import { formatted, link } from "./format";

export type ShownContent = ChatItem["content"];
type Type = ShownContent["type"];
/** The content of one type. Some of them share a shape, which `Extract` does not take apart. */
type Of<T extends Type, C = ShownContent> = C extends { type: Type } ? (T extends C["type"] ? C : never) : never;
type Renderer<T extends Type> = (content: Of<T>) => Node[];

const line = (text: string | null | undefined): Node[] => (text ? [h("p", {}, formatted(text))] : []);

/** Names a file. #2858 (W3) shows the file itself. */
const file = (label: string, { caption, available, filename }: Media): Node[] => [
  h("p", {
    className: "kind",
    text: `${label}${filename ? `: ${filename}` : ""}${available ? "" : ` (${APP_TEXT.removed})`}`,
  }),
  ...line(caption),
];

/** The question and its answers as a list to read. #2858 (W3) makes them a choice; typing an answer works already. */
const prompt = ({ header, body, footer, question }: Of<"prompt">): Node[] => {
  const options =
    question.kind === "list"
      ? question.sections.flatMap((section) => section.options)
      : question.kind === "date_picker"
        ? question.dates
        : question.options;
  return [
    ...line(header),
    ...line(body),
    h(
      "ul",
      {},
      options.map(({ title }) => h("li", { text: title, attrs: { dir: "auto" } })),
    ),
    ...line(footer),
  ];
};

const outgoingLabel = ({ submission }: Of<"outgoing">): string => {
  switch (submission.type) {
    case "text":
      return submission.text.body;
    case "reaction":
      return submission.reaction.emoji;
    case "interactive":
      return "…";
    case "audio":
      return submission.audio.voice ? APP_TEXT.voice : APP_TEXT.audio;
    default:
      return APP_TEXT[submission.type];
  }
};

const RENDERERS: { [T in Type]: Renderer<T> } = {
  text: ({ text }) => formatted(text),
  image: ({ media }) => file(APP_TEXT.image, media),
  video: ({ media }) => file(APP_TEXT.video, media),
  audio: ({ media }) => file(media.voice ? APP_TEXT.voice : APP_TEXT.audio, media),
  document: ({ media }) => file(APP_TEXT.document, media),
  location: ({ latitude, longitude, name, address }) => [
    h("p", { className: "kind", text: name ? `${APP_TEXT.location}: ${name}` : APP_TEXT.location }),
    h("p", { text: address ?? `${latitude}, ${longitude}` }),
  ],
  prompt,
  link: ({ header, body, footer, label, url }) => [
    ...line(header),
    ...line(body),
    h("p", {}, [link(url, label) ?? document.createTextNode(label)]),
    ...line(footer),
  ],
  reply: ({ title }) => [document.createTextNode(title)],
  /** Something else than a text on its way. */
  outgoing: (content) => [document.createTextNode(outgoingLabel(content))],
  unknown: () => {
    console.warn("[Web chat] A message has a type that this version cannot show.");
    return [document.createTextNode(APP_TEXT.unknown)];
  },
};

export const renderContent = (content: ShownContent): Node[] =>
  (RENDERERS[content.type] as (content: ShownContent) => Node[])(content);
