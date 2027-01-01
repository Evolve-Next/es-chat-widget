/** The Visitor API of the pinned contract (`contract/webchat/v1`): what the API sends, read without trusting it. */
import type {
  Capabilities,
  Change,
  Content,
  Media,
  Message,
  Option,
  Position,
  PromptText,
  Question,
  ReplyKind,
  Side,
} from "../conversation/message";

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {};
const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : []);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
/** Counted up one by one, which stops working beyond the safe integers. */
const sequenceOf = (value: unknown): number | null => (Number.isSafeInteger(value) ? count(value) : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
const side = (value: unknown): Side | null => (value === "business" || value === "visitor" ? value : null);

/** Bodies of POST /conversations and POST /messages, without the ID and the context that every one of them has. */
export type Submission =
  | { type: "text"; text: { body: string } }
  | { type: "image"; image: { id: string; caption?: string } }
  | { type: "video"; video: { id: string; caption?: string } }
  | { type: "audio"; audio: { id: string; voice: boolean } }
  | { type: "document"; document: { id: string; filename?: string; caption?: string } }
  | { type: "location"; location: { latitude: number; longitude: number; name?: string; address?: string } }
  | { type: "interactive"; reply_to: string; interactive: { type: ReplyKind; [reply: string]: unknown } }
  | { type: "reaction"; reaction: { message_id: string; emoji: string } };

const REPLY: Record<Question["kind"], ReplyKind> = {
  button: "button_reply",
  list: "list_reply",
  date_picker: "date_reply",
  csat: "csat_reply",
};

export const answerPrompt = (kind: Question["kind"], promptId: string, optionId: string): Submission => {
  const type = REPLY[kind];
  return { type: "interactive", reply_to: promptId, interactive: { type, [type]: { id: optionId } } };
};

export const reactTo = (messageId: string, emoji: string): Submission => ({
  type: "reaction",
  reaction: { message_id: messageId, emoji },
});

export interface VisitorContext {
  page_url?: string;
  page_title?: string;
  /** Newer than our copy of the contract. With a first message: the page of the website where the Visitor arrived. */
  landing_page_url?: string;
  referrer?: string;
  utm?: Partial<Record<"source" | "medium" | "campaign" | "term" | "content", string>>;
  device_type?: "mobile" | "tablet" | "desktop";
  language?: string;
  timezone?: string;
}

/** The longest value of each context field, in Unicode code points. */
export const CONTEXT_LIMITS = { url: 2048, title: 300, utm: 255, language: 35 } as const;

const UNKNOWN: Content = { type: "unknown" };

const readMedia = (value: unknown): Media | null => {
  const media = fields(value);
  const id = text(media.id);
  if (!id) return null;
  return {
    id,
    mimeType: text(media.mime_type),
    filename: text(media.filename),
    size: count(media.size),
    available: media.available !== false,
    caption: text(media.caption),
    voice: media.voice === true,
    durationSeconds: count(media.duration_seconds),
    width: count(media.width),
    height: count(media.height),
    previewId: text(media.preview_id),
  };
};

const readOptions = (value: unknown): Option[] =>
  list(value).flatMap((option) => {
    const id = text(option.id);
    const title = text(option.title);
    const description = text(option.description);
    return id && title ? [{ id, title, ...(description ? { description } : {}) }] : [];
  });

const readQuestion = (kind: unknown, action: Fields): Question | null => {
  switch (kind) {
    case "button":
      return { kind, options: readOptions(list(action.buttons).map((button) => button.reply)) };
    case "list":
      return {
        kind,
        button: text(action.button) ?? "",
        sections: list(action.sections).map((section) => ({
          title: text(section.title),
          options: readOptions(section.rows),
        })),
      };
    case "date_picker":
      return {
        kind,
        timeZone: text(action.time_zone) ?? "UTC",
        dates: list(action.dates).flatMap((entry) => {
          const date = text(entry.date);
          return date ? readOptions([entry]).map((option) => ({ ...option, date })) : [];
        }),
      };
    case "csat":
      return { kind, options: readOptions(action.options) };
    default:
      return null;
  }
};

const REPLIES = ["button_reply", "list_reply", "date_reply", "csat_reply"] as const;
/** Nothing else ever becomes a link, `javascript:` least of all. */
const SAFE_LINK = /^(https?:\/\/|mailto:|tel:)\S+$/;

const readInteractive = (value: unknown): Content => {
  const interactive = fields(value);
  const reply = REPLIES.find((kind) => kind === interactive.type);
  if (reply) {
    const [option] = readOptions([interactive[reply]]);
    return option ? { type: "reply", kind: reply, optionId: option.id, title: option.title } : UNKNOWN;
  }
  const action = fields(interactive.action);
  const words: PromptText = {
    header: text(fields(interactive.header).text),
    body: text(fields(interactive.body).text) ?? "",
    footer: text(fields(interactive.footer).text),
  };
  if (interactive.type === "cta_url") {
    const { display_text: label, url } = fields(action.parameters);
    if (typeof label !== "string" || typeof url !== "string" || !SAFE_LINK.test(url)) return UNKNOWN;
    return { type: "link", label, url, ...words };
  }
  const question = readQuestion(interactive.type, action);
  if (!question) return UNKNOWN;
  const state = interactive.state === "answered" || interactive.state === "closed" ? interactive.state : "open";
  return { type: "prompt", question, state, selectedOptionId: text(interactive.selected_option_id), ...words };
};

const readContent = (message: Fields): Content => {
  switch (message.type) {
    case "text": {
      const body = text(fields(message.text).body);
      return body === null ? UNKNOWN : { type: "text", text: body };
    }
    case "image":
    case "video":
    case "audio":
    case "document": {
      const media = readMedia(message[message.type]);
      return media ? { type: message.type, media } : UNKNOWN;
    }
    case "location": {
      const { latitude, longitude, name, address } = fields(message.location);
      if (typeof latitude !== "number" || typeof longitude !== "number") return UNKNOWN;
      return { type: "location", latitude, longitude, name: text(name), address: text(address) };
    }
    case "interactive":
      return readInteractive(message.interactive);
    default:
      return UNKNOWN;
  }
};

export const readMessage = (value: unknown): Message | null => {
  const message = fields(value);
  const id = text(message.id);
  const sender = side(message.sender);
  if (!id || !sender) return null;
  const reactions: Message["reactions"] = {};
  for (const reaction of list(message.reactions)) {
    const by = side(reaction.sender);
    const emoji = text(reaction.emoji);
    if (by && emoji) reactions[by] = emoji;
  }
  return {
    id,
    sender,
    senderName: sender === "business" ? text(message.sender_name)?.trim() || undefined : undefined,
    createdAt: text(message.created_at) ?? "",
    content: readContent(message),
    clientMessageId: text(message.client_message_id),
    replyTo: text(message.reply_to),
    reactions,
  };
};

const readWhat = (event: Fields): Change["what"] => {
  const data = fields(event.data);
  if (event.event === "message.created") {
    const message = readMessage(data);
    if (message) return { kind: "created", message, closedPrompts: strings(event.closed_message_ids) };
  }
  if (event.event === "message.reaction") {
    const messageId = text(data.message_id);
    const sender = side(data.sender);
    if (messageId && sender) return { kind: "reaction", messageId, sender, emoji: text(data.emoji) ?? "" };
  }
  if (event.event === "message.delivered" || event.event === "message.read") {
    const by = side(data.side);
    const through = text(data.through_message_id);
    if (by && through) return { kind: event.event === "message.read" ? "read" : "delivered", side: by, through };
  }
  return { kind: "unknown" };
};

/** @returns null for an event without a place in the order, such as `typing.changed` */
export const readChange = (value: unknown): Change | null => {
  const event = fields(value);
  const sequence = sequenceOf(event.sequence);
  if (sequence === null) return null;
  return { eventId: text(event.event_id) ?? `#${sequence}`, sequence, what: readWhat(event) };
};

export interface ConversationAnswer {
  canSend: boolean;
  canUpload: boolean;
  unreadCount: number;
  lastMessageId: string | null;
  eventCursor: string;
  eventSequence: number;
  receipts: Record<Side, Position>;
}

const readPosition = (value: unknown): Position => {
  const position = fields(value);
  return { delivered: text(position.delivered_through_message_id), read: text(position.read_through_message_id) };
};

export const readConversation = (payload: unknown): ConversationAnswer | null => {
  const conversation = fields(payload);
  const eventCursor = text(conversation.event_cursor);
  const eventSequence = sequenceOf(conversation.event_sequence);
  if (!eventCursor || eventSequence === null) return null;
  const receipts = fields(conversation.receipts);
  return {
    canSend: conversation.can_send === true,
    canUpload: conversation.can_upload === true,
    unreadCount: count(conversation.unread_count) ?? 0,
    lastMessageId: text(conversation.last_message_id),
    eventCursor,
    eventSequence,
    receipts: { business: readPosition(receipts.business), visitor: readPosition(receipts.visitor) },
  };
};

export interface HistoryAnswer {
  /** Oldest first. */
  messages: Message[];
  /** Cursor of the next older page; null when there is none. */
  older: string | null;
}

export const readHistory = (payload: unknown): HistoryAnswer | null => {
  const { messages, pagination } = fields(payload);
  if (!Array.isArray(messages)) return null;
  const { has_older: hasOlder, before } = fields(pagination);
  return {
    messages: messages.map(readMessage).filter((message) => message !== null),
    older: hasOlder === true ? text(before) : null,
  };
};

export interface EventsAnswer {
  changes: Change[];
  after: string;
  hasMore: boolean;
}

export const readEvents = (payload: unknown): EventsAnswer | null => {
  const { events, pagination } = fields(payload);
  const { after, has_more: hasMore } = fields(pagination);
  if (!Array.isArray(events) || typeof after !== "string") return null;
  return {
    changes: events.map(readChange).filter((change) => change !== null),
    after,
    hasMore: hasMore === true,
  };
};

export interface UnreadAnswer {
  unreadCount: number;
  lastMessageId: string | null;
}

export const readUnread = (payload: unknown): UnreadAnswer | null => {
  const unread = fields(payload);
  const unreadCount = count(unread.unread_count);
  return unreadCount === null ? null : { unreadCount, lastMessageId: text(unread.last_message_id) };
};

export interface AvailabilityAnswer extends Capabilities {
  retryAfterMs: number;
}

/** A capability is on only when the API says exactly `true`. */
export const readAvailability = (payload: unknown): AvailabilityAnswer => {
  const answer = fields(payload);
  return {
    canStart: answer.can_start === true,
    canSend: answer.can_send === true,
    canUpload: answer.can_upload === true,
    canReact: answer.can_react === true,
    canSubmitCsat: answer.can_submit_csat === true,
    retryAfterMs: seconds(answer.retry_after),
  };
};

export interface AcceptedAnswer {
  messageId: string;
  acceptedAt: string;
}

export const readAccepted = (payload: unknown): AcceptedAnswer | null => {
  const accepted = fields(payload);
  const messageId = text(accepted.message_id);
  return messageId ? { messageId, acceptedAt: text(accepted.accepted_at) ?? "" } : null;
};

/** A day. A browser's timer runs at once when it is told to wait longer than 24.8 days. */
const LONGEST_WAIT_S = 86_400;

/** Milliseconds for a `retry_after` in seconds; 0 when there is none. */
export const seconds = (value: unknown): number => {
  const number = Number(value);
  return number > 0 ? Math.min(number, LONGEST_WAIT_S) * 1000 : 0;
};

/**
 * What a refusal asks of Web chat:
 *
 * - `transient` — nobody answered, or not for now: try the same again
 * - `expired`, `revoked` — the conversation is over for this browser
 * - `credential` — the API does not know this secret
 * - `hidden` — Web chat is not for this page: disabled, or another website
 * - `update` — this version of Web chat is too old
 * - `cursor` — reload the history
 * - `verify` — a check that the Visitor is a person comes first
 * - `unavailable` — no new messages now; never repeated without the Visitor
 * - `refused` — this request will never be accepted
 */
export type Verdict =
  | "transient"
  | "expired"
  | "revoked"
  | "credential"
  | "hidden"
  | "update"
  | "cursor"
  | "verify"
  | "unavailable"
  | "refused";

/** The conversation is over, or Web chat is: no request helps any more. */
export const OVER: ReadonlySet<Verdict> = new Set(["expired", "revoked", "credential", "hidden", "update"]);

const VERDICTS = new Map<string, Verdict>(
  Object.entries({
    INVALID_REQUEST: "refused",
    INVALID_CREDENTIAL: "credential",
    ORIGIN_NOT_ALLOWED: "hidden",
    CHANNEL_DISABLED: "hidden",
    VERIFICATION_REQUIRED: "verify",
    VERIFICATION_FAILED: "refused",
    UPLOADS_DISABLED: "refused",
    FILE_NOT_FOUND: "refused",
    MESSAGE_ID_CONFLICT: "refused",
    STALE_INTERACTION: "refused",
    CONVERSATION_EXPIRED: "expired",
    CONVERSATION_REVOKED: "revoked",
    CURSOR_EXPIRED: "cursor",
    FILE_TOO_LARGE: "refused",
    UNSUPPORTED_FILE_TYPE: "refused",
    VALIDATION_FAILED: "refused",
    WIDGET_UPDATE_REQUIRED: "update",
    MESSAGE_RATE_LIMITED: "transient",
    UPLOAD_RATE_LIMITED: "transient",
    CHAT_UNAVAILABLE: "unavailable",
    UPLOAD_UNAVAILABLE: "refused",
    SERVICE_UNAVAILABLE: "transient",
  }),
);

export interface Failure {
  ok: false;
  verdict: Verdict;
  /** `payload.code`; `NETWORK` when no readable answer came. An unknown code is passed on as it is. */
  code: string;
  retryAfterMs: number;
  /** For `verify`: the public key of the check. */
  siteKey: string | null;
}

export const NO_ANSWER: Failure = { ok: false, verdict: "transient", code: "NETWORK", retryAfterMs: 0, siteKey: null };

/**
 * A code this version does not know is treated by its status. None of these ends a conversation: a proxy or a firewall
 * between here and the API may have answered, and the secret would be gone for good.
 */
const byStatus = (status: number, code: string | null): Verdict => {
  // An API without this one route. Whether it has Web chat at all is what GET /settings told the loader
  if (status === 404 && !code) return "transient";
  if (status === 426) return "update";
  return status >= 500 || [401, 408, 410, 429].includes(status) ? "transient" : "refused";
};

/** Reads the refusal in an HTTP answer or in the `data` of a Socket.IO `connect_error`. */
export const readFailure = (status: number, details: unknown): Failure => {
  const { code: value, retry_after: retryAfter, site_key: siteKey } = fields(details);
  const code = text(value);
  return {
    ok: false,
    verdict: VERDICTS.get(code ?? "") ?? byStatus(status, code),
    code: code ?? `HTTP_${status}`,
    retryAfterMs: seconds(retryAfter),
    siteKey: text(siteKey),
  };
};

/** `scope` of GET /settings: the same for every widget key of one business. null when the API is older than that. */
export const readScope = (settings: unknown): string | null => {
  const scope = text(fields(settings).scope);
  return scope && /^[\w-]+$/.test(scope) ? scope : null;
};

/** The payload of an EasySocial envelope; undefined when it is not one. */
export const readEnvelope = (body: unknown): unknown => {
  const envelope = fields(body);
  return envelope.success === true ? envelope.payload : undefined;
};
export const refusalDetails = (body: unknown): unknown => fields(body).payload;

/** Transient events of the socket, which have no place in the order. */
export type Signal =
  | { kind: "ready"; sequence: number }
  | { kind: "typing"; typing: boolean }
  | ({ kind: "unread" } & UnreadAnswer)
  | ({ kind: "availability" } & AvailabilityAnswer)
  | { kind: "over"; failure: Failure };

/** Reads one socket frame: a change, a signal, or null for an event this version does not know. */
export const readFrame = (value: unknown): Change | Signal | null => {
  const change = readChange(value);
  if (change) return change;
  const { event, data } = fields(value);
  switch (event) {
    case "conversation.ready":
      return { kind: "ready", sequence: sequenceOf(fields(data).sequence) ?? 0 };
    case "typing.changed":
      return { kind: "typing", typing: fields(data).typing === true };
    case "unread.updated": {
      const unread = readUnread(data);
      return unread && { kind: "unread", ...unread };
    }
    case "availability.changed":
      return { kind: "availability", ...readAvailability(data) };
    case "conversation.revoked": {
      const failure = readFailure(410, data);
      // The event itself says that it is over, whatever the reason
      return { kind: "over", failure: failure.verdict === "transient" ? { ...failure, verdict: "revoked" } : failure };
    }
    default:
      return null;
  }
};

/** What Web chat says on the socket. */
export type VisitorFrame =
  | { event: "message.delivered" | "message.read"; data: { through_message_id: string } }
  | { event: "typing.changed"; data: { typing: boolean } }
  | { event: "presence.heartbeat"; data: { chat_open: boolean; visible: boolean } };
