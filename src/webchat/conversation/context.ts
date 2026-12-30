import type { VisitorContext } from "../contract/visitor";
import { CONTEXT_LIMITS } from "../contract/visitor";

const CAMPAIGN_FIELDS = ["source", "medium", "campaign", "term", "content"] as const;

const clip = (text: string, limit: number) => [...text].slice(0, limit).join("");

/** `address` without its query, its fragment and any login, or undefined when it is no web address. */
const pageUrl = (address: string): string | undefined => {
  try {
    const { protocol, origin, pathname } = new URL(address);
    const url = origin + pathname;
    return /^https?:$/.test(protocol) && url.length <= CONTEXT_LIMITS.url ? url : undefined;
  } catch {
    return undefined;
  }
};

const campaign = (address: string): VisitorContext["utm"] => {
  try {
    const query = new URL(address).searchParams;
    const found = CAMPAIGN_FIELDS.flatMap((field) => {
      const value = query.get(`utm_${field}`)?.trim();
      return value ? [[field, clip(value, CONTEXT_LIMITS.utm)]] : [];
    });
    return found.length ? Object.fromEntries(found) : undefined;
  } catch {
    return undefined;
  }
};

const timeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

/** No precise model: only what decides how a page is laid out. */
const deviceType = (window: Window): VisitorContext["device_type"] => {
  if (!window.matchMedia("(pointer: coarse)").matches) return "desktop";
  return Math.min(window.screen.width, window.screen.height) < 600 ? "mobile" : "tablet";
};

/** The page the Visitor is on. Only its address without what follows, as a query can hold personal data. */
export const currentPage = (window: Window): VisitorContext => ({
  page_url: pageUrl(window.location.href),
  page_title: clip(window.document.title.trim(), CONTEXT_LIMITS.title) || undefined,
  language: window.navigator.language?.slice(0, CONTEXT_LIMITS.language) || undefined,
  timezone: timeZone(),
});

/**
 * How the Visitor came to the website. A site that changes pages without loading them has moved on by the time the chat
 * opens, so the address comes from the browser's own record of the page load.
 */
export const firstContact = (window: Window): VisitorContext => {
  const [navigation] = window.performance?.getEntriesByType?.("navigation") ?? [];
  const landing = navigation && pageUrl(navigation.name) ? navigation.name : window.location.href;
  const page = currentPage(window);
  return {
    ...page,
    page_url: pageUrl(landing),
    page_title: pageUrl(landing) === page.page_url ? page.page_title : undefined,
    referrer: pageUrl(window.document.referrer),
    utm: campaign(landing),
    device_type: deviceType(window),
  };
};
