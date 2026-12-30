const DELAYS_MS = [1000, 2000, 4000, 8000, 16_000];

/** How often a failed request is repeated before the Visitor has to ask for it. */
export const MAX_RETRIES = DELAYS_MS.length;

/** The wait after `failures` failures in a row (from 1), with up to 25% added so that browsers do not return together. */
export const backoff = (failures: number, random: () => number, longestMs = 30_000): number =>
  Math.min((DELAYS_MS[failures - 1] ?? longestMs) * (1 + random() * 0.25), longestMs);
