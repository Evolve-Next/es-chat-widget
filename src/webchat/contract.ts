/** Public Visitor boundary pinned to API-1. Internal management and Agent contracts are not bundled. */
export const CONTRACT_VERSION = "1.0.0";
export const CONTRACT_REVISION = "d4a73126e3117ba8365b72fb34d3a8f86bf14525";
export interface Settings {
  enabled: boolean;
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
