/** What the chat shows for one business. Strings are what the business typed: rendered as text, never as HTML. */
export interface WebChatSettings {
  name: string;
  /** https: URL, or null for the generic chat icon. */
  avatarUrl: string | null;
  /** Header, launcher and accents. */
  primaryColor: string;
  colorScheme: "light" | "dark" | "auto";
  /** Background of the Visitor's own messages. The primary colour unless the business picked another. */
  visitorBubbleColor: string;
  /** Colour for the page ground, or null to derive it from the primary colour. */
  businessBubbleColor: string | null;
  side: "left" | "right";
  welcomeMessage: string;
  /** Zero to four plain labels. */
  starters: string[];
  /** "Continue on WhatsApp" link; null hides the action. */
  whatsappUrl: string | null;
  /** "Powered by" name; null hides the line. */
  brandName: string | null;
  privacyUrl: string | null;
  unavailableMessage: string;
}

/** The part that the loader needs for its launcher. */
export type LauncherSettings = Pick<WebChatSettings, "name" | "primaryColor" | "side">;

/** Used for fields the API left out (settings decision #2820, item 4). */
export const DEFAULT_LAUNCHER = { name: "Chat", primaryColor: "#2563EB" } as const;
export const DEFAULT_SETTINGS = {
  ...DEFAULT_LAUNCHER,
  colorScheme: "auto",
  welcomeMessage: "Hello! How can we help you?",
  unavailableMessage: "We're currently unavailable. Please try again later.",
} as const;
