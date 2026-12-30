const PROTOCOLS = ["http:", "https:", "mailto:", "tel:"];

/**
 * The address behind a link button, or null when it is none that may be opened. Open it in a new tab with
 * `rel="noopener noreferrer"`. Opening one sends nothing to the business.
 */
export const safeLink = (address: string): string | null => {
  try {
    const url = new URL(address);
    return PROTOCOLS.includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

const isOnEarth = (value: number, most: number) => Number.isFinite(value) && Math.abs(value) <= most;

/** "Open in Maps"; null for a place that does not exist. */
export const mapsLink = ({ latitude, longitude }: { latitude: number; longitude: number }): string | null =>
  isOnEarth(latitude, 90) && isOnEarth(longitude, 180)
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latitude},${longitude}`)}`
    : null;
