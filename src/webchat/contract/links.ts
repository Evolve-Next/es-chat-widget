/**
 * The address behind a link, or null when it is none that may be opened. Open it in a new tab with
 * `rel="noopener noreferrer"`. Opening one sends nothing to the business.
 */
export const safeLink = (address: string, protocols = ["http:", "https:", "mailto:", "tel:"]): string | null => {
  try {
    const url = new URL(address);
    return protocols.includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};
