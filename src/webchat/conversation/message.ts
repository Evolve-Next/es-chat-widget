/** What a chat consists of, in the words of the chat. `src/webchat/contract/` turns the wire format into these. */

export type Side = "business" | "visitor";

export interface Media {
  /** For `GET /files/:id`. */
  id: string;
  mimeType: string | null;
  filename: string | null;
  size: number | null;
  /** False when the file was removed or has expired. */
  available: boolean;
  caption: string | null;
  /** Audio only: recorded as a voice note. */
  voice: boolean;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  /** File ID of a small image. */
  previewId: string | null;
}

export interface Option {
  id: string;
  title: string;
  description?: string;
}

/** The ways in which a business asks for one answer. */
export type Question =
  | { kind: "button"; options: Option[] }
  | { kind: "list"; button: string; sections: { title: string | null; options: Option[] }[] }
  | { kind: "date_picker"; timeZone: string; dates: (Option & { date: string })[] }
  | { kind: "csat"; options: Option[] };

export interface PromptText {
  header: string | null;
  body: string;
  footer: string | null;
}

export type PromptState = "open" | "answered" | "closed";

export type ReplyKind = "button_reply" | "list_reply" | "date_reply" | "csat_reply";

/** `unknown`: a type this version cannot show. It keeps its place in the chat. */
export type Content =
  | { type: "text"; text: string }
  | { type: "image" | "video" | "audio" | "document"; media: Media }
  | { type: "location"; latitude: number; longitude: number; name: string | null; address: string | null }
  | ({ type: "prompt"; question: Question; state: PromptState; selectedOptionId: string | null } & PromptText)
  | ({ type: "link"; label: string; url: string } & PromptText)
  | { type: "reply"; kind: ReplyKind; optionId: string; title: string }
  | { type: "unknown" };

export interface Message {
  id: string;
  sender: Side;
  senderName?: string;
  /** ISO 8601, set by the API. */
  createdAt: string;
  content: Content;
  /** On the Visitor's own messages: the ID that this browser gave the message. */
  clientMessageId: string | null;
  /** The prompt that this message answers. */
  replyTo: string | null;
  /** At most one per side. */
  reactions: Partial<Record<Side, string>>;
}

/** How far a side received and read the messages of the other side: up to and including these messages. */
export interface Position {
  delivered: string | null;
  read: string | null;
}

/** A durable change in the conversation. `sequence` rises by one each time. */
export interface Change {
  eventId: string;
  sequence: number;
  what:
    | { kind: "created"; message: Message; closedPrompts: string[] }
    | { kind: "reaction"; messageId: string; sender: Side; emoji: string }
    | { kind: "delivered" | "read"; side: Side; through: string }
    /** An event this version does not know: it only takes its place in the order. */
    | { kind: "unknown" };
}

/** What the Visitor can do now. */
export interface Capabilities {
  canStart: boolean;
  canSend: boolean;
  canUpload: boolean;
  canReact: boolean;
  canSubmitCsat: boolean;
}
