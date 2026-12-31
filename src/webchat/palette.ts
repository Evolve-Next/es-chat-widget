/** All colours of the open chat in OKLCH, from the business settings, each checked for WCAG contrast. */
import { contrast, paint } from "./colour";
import { DEFAULT_LAUNCHER } from "./settings";

type Lch = [lightness: number, chroma: number, hue: number];

const parseHex = (colour: string | null | undefined): string | null => {
  if (!colour) return null;
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim());
  if (!match?.[1]) return null;
  const hex = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
  return `#${hex.toLowerCase()}`;
};

const toLinear = (part: number) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
const fromLinear = (part: number) => (part <= 0.0031308 ? part * 12.92 : 1.055 * part ** (1 / 2.4) - 0.055);

/** Converts a 6-digit hex colour into OKLCH `[L, C, H]`. */
export const toLch = (hex: string): Lch => {
  const [r, g, b] = [1, 3, 5].map((at) => toLinear(parseInt(hex.slice(at, at + 2), 16) / 255)) as Lch;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(A, B), Math.atan2(B, A)];
};

const toRgb = ([L, C, H]: Lch) => {
  const A = C * Math.cos(H);
  const B = C * Math.sin(H);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
};

/** Reduces chroma until sRGB can display the colour, keeping the hue. */
const toHex = ([L, C, H]: Lch): string => {
  let chroma = C;
  while (chroma > 0.002 && toRgb([L, chroma, H]).some((part) => part < -0.001 || part > 1.001)) chroma *= 0.94;
  return `#${toRgb([L, chroma, H])
    .map((part) => Math.round(Math.min(1, Math.max(0, fromLinear(Math.max(0, part)))) * 255))
    .map((part) => part.toString(16).padStart(2, "0"))
    .join("")}`;
};

/** Moves lightness along `direction` until `colour` meets `wanted` contrast on every one of `grounds`. */
const readable = ([L, C, H]: Lch, grounds: string[], wanted: number, direction: 1 | -1): string => {
  let light = L;
  let hex = toHex([light, C, H]);
  while (grounds.some((ground) => contrast(hex, ground) < wanted) && (direction > 0 ? light < 1 : light > 0)) {
    light = Math.min(1, Math.max(0, light + 0.01 * direction));
    hex = toHex([light, C, H]);
  }
  return hex;
};

/** Builds the light palette for the open chat from the business's colours. */
export const createPalette = (primary: string, visitor?: string | null, business?: string | null) => {
  const brand = parseHex(primary) ?? DEFAULT_LAUNCHER.primaryColor.toLowerCase();
  const [L, C, H] = toLch(brand);
  const button = paint(brand, DEFAULT_LAUNCHER.primaryColor);

  const groundSource = parseHex(business);
  const [gL, gC, gH] = groundSource ? toLch(groundSource) : [L, C, H];
  // The page ground always stays light (OKLCH L >= 0.955) so text can reach 4.5 in several strengths
  const ground = groundSource
    ? toHex([Math.max(gL, 0.96), gL >= 0.96 ? Math.min(gC, 0.014) : Math.min(gC * 0.14, 0.014), gH])
    : toHex([0.992, Math.min(C * 0.02, 0.004), H]);
  const groundL = toLch(ground)[0];
  const raised = "#ffffff";
  const well = toHex([Math.min(groundL - 0.025, 0.958), Math.min(gC * 0.07, 0.012), gH]);
  const line = toHex([Math.min(groundL - 0.08, 0.895), Math.min(gC * 0.1, 0.018), gH]);
  const grounds = [ground, raised, well];

  const headingSource = parseHex(visitor);
  const headingLch = headingSource ? toLch(headingSource) : ([L, C, H] as Lch);

  const warnBg = toHex([0.96, 0.055, 1.65]);
  const scrim = toHex([0.21, Math.min(C * 0.04, 0.01), H]);
  const map = toHex([0.91, 0.024, 2.5]);

  return {
    solid: button.background,
    "on-solid": button.text,
    ground,
    raised,
    well,
    line,
    /** Edge of interactive controls: 3 to 1 (WCAG 1.4.11). */
    rim: readable([0.7, Math.min(C * 0.3, 0.04), H], [ground, raised], 3, -1),
    ink: readable([0.24, Math.min(C * 0.2, 0.03), H], grounds, 4.5, -1),
    quiet: readable([0.53, Math.min(C * 0.2, 0.025), H], grounds, 4.5, -1),
    accent: readable([L, C, H], grounds, 4.5, -1),
    heading: readable(headingLch, grounds, 4.5, -1),
    wrong: readable([0.52, 0.17, 0.45], [...grounds, map], 4.5, -1),
    "warn-bg": warnBg,
    "warn-line": toHex([0.85, 0.13, 1.55]),
    "warn-ink": readable([0.38, 0.1, 1.05], [warnBg], 4.5, -1),
    whatsapp: readable([0.52, 0.145, 2.55], ["#ffffff", ...grounds], 4.5, -1),
    "on-whatsapp": "#ffffff",
    scrim,
    "on-scrim": "#ffffff",
    "scrim-line": readable([0.45, Math.min(C * 0.06, 0.015), H], [scrim], 3, 1),
    map,
  };
};

export type Palette = ReturnType<typeof createPalette>;
