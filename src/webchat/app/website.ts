import { luminance } from "../colour";

/** The first sufficiently opaque background wins. At this luminance black and white have equal contrast. */
export const readWebsite = (backgrounds: Uint8ClampedArray[], scheme: string, prefersDark: boolean) => {
  for (const pixel of backgrounds) {
    if (pixel[3]! >= 128) return luminance([pixel[0]!, pixel[1]!, pixel[2]!]) < Math.sqrt(0.0525) - 0.05;
  }
  return scheme.includes("dark") && (!scheme.includes("light") || prefersDark);
};

export const websiteIsDark = () => {
  const root = getComputedStyle(document.documentElement);
  const canvas = document.createElement("canvas");
  // Without it, Chromium writes a warning into the website's console
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const pixels = ctx
    ? [getComputedStyle(document.body), root].map((style, x) => {
        ctx.fillStyle = style.backgroundColor;
        ctx.fillRect(x, 0, 1, 1);
        return ctx.getImageData(x, 0, 1, 1).data;
      })
    : [];
  return readWebsite(pixels, root.colorScheme || "", window.matchMedia("(prefers-color-scheme: dark)").matches);
};
