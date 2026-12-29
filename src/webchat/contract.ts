/** Public Visitor boundary pinned to API-1. Internal management and Agent contracts are not bundled. */
export const CONTRACT_VERSION = "1.0.10";
export const CONTRACT_REVISION = "c95a76ebd7f5987c14f304ee2fd7f0347dd4124f";
export interface Settings {
  enabled: boolean;
  identity_scope?: string;
  appearance: {
    name: string;
    avatar_url: string | null;
    primary_color: string;
    position: "left" | "right";
    visitor_bubble_color?: string;
    business_bubble_color?: string;
  };
  welcome: { message: string; starters: string[] };
  features: { file_uploads: boolean; voice_notes: boolean; location: boolean };
  whatsapp: { enabled: boolean; url: string | null };
  branding: { name: string | null };
  privacy_url: string | null;
  unavailable_message: string;
}
export interface Envelope<T> {
  status: number;
  success: boolean;
  message: string;
  payload: T;
}

export interface Context {
  page_url?: string;
  page_title?: string;
  referrer?: string;
  utm?: { source?: string; medium?: string; campaign?: string };
  device_type?: string;
  language?: string;
  timezone?: string;
}
export interface MessagePosition {
  through_message_id: string | null;
  at: string | null;
}
export interface ReceiptSide {
  delivered: MessagePosition;
  read: MessagePosition;
}
export interface InteractionState {
  interaction_id: string;
  state: "pending" | "selected" | "obsolete";
  selected_option_id: string | null;
  selected_title: string | null;
}
export interface RecoverySnapshot {
  cursor: string;
  sequence: number;
  unread_count: number;
  receipts: { visitor: ReceiptSide; business: ReceiptSide };
  reactions: { message_id: string; visitor: string | null; business: string | null }[];
  interactions: { message_id: string; interaction: InteractionState }[];
}
export interface PublicMessage {
  id: string;
  sender: "business" | "visitor";
  created_at: string;
  type: string;
  text?: { body: string };
  reply_to?: string;
  interaction?: InteractionState | null;
  [key: string]: unknown;
}
export interface MessagePage {
  messages: PublicMessage[];
  pagination: { has_older: boolean; before: string | null; after: string | null };
  snapshot: RecoverySnapshot;
}
export interface Conversation {
  state: "active";
  expires_at: string;
  unread_count: number;
  can_send: boolean;
  can_upload: boolean;
  last_message_id: string | null;
  snapshot: RecoverySnapshot;
}
export interface Availability {
  available: boolean;
  can_start: boolean;
  can_send: boolean;
  can_upload: boolean;
  can_react: boolean;
  can_submit_csat: boolean;
  retry_after: number | null;
}
export interface Acknowledgement {
  message_id: string;
  client_message_id: string;
  accepted_at: string;
}
export interface Unread {
  unread_count: number;
  last_message_id: string | null;
}
export interface DurableEvent {
  event: string;
  event_id: string;
  sequence: number;
  cursor: string;
  occurred_at: string;
  data: unknown;
}
export interface EventPage {
  events: DurableEvent[];
  pagination: { after: string; has_more: boolean };
}
export interface Outgoing {
  client_message_id: string;
  type: string;
  context?: Context;
  [key: string]: unknown;
}
