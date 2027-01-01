/** What the business switched on for Visitors, from the public settings. */
export interface Features {
  uploads: boolean;
  voice: boolean;
  location: boolean;
}

/** @param payload `payload` of GET /settings. A feature is on only when the API says exactly `true`. */
export const readFeatures = (payload: unknown): Features => {
  const { file_uploads, voice_notes, location } =
    (payload as { features?: Record<string, unknown> | null } | null)?.features ?? {};
  return { uploads: file_uploads === true, voice: voice_notes === true, location: location === true };
};
