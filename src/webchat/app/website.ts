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
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  const pixels = ctx
    ? [getComputedStyle(document.body), root].map((style) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = style.backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data;
      })
    : [];
  return readWebsite(pixels, root.colorScheme || "", window.matchMedia("(prefers-color-scheme: dark)").matches);
};
