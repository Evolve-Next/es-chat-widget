/**
 * `payload` of `VisitorSettingsResponse`. The contract requires most fields. All are optional here, so that a wrong
 * answer costs one field and not the chat.
 */
export interface WireSettings {
  /** Read by `readScope` in `visitor.ts`. */
  scope?: string;
  enabled?: boolean;
  appearance?: {
    name?: string | null;
    avatar_url?: string | null;
    primary_color?: string | null;
    color_scheme?: string | null;
    position?: string | null;
    /** Null or absent: the widget's default. Same for the next one. */
    visitor_bubble_color?: string | null;
    business_bubble_color?: string | null;
  } | null;
  welcome?: { message?: string | null; starters?: string[] | null } | null;
  features?: { file_uploads?: boolean; voice_notes?: boolean; location?: boolean } | null;
  whatsapp?: { enabled?: boolean; url?: string | null } | null;
  branding?: { name?: string | null } | null;
  privacy_url?: string | null;
  unavailable_message?: string | null;
}
