/** All colours of the open chat in OKLCH, from the business settings, each checked for WCAG contrast. */
import { contrast, paint } from "./colour";
import { DEFAULT_LAUNCHER } from "./settings";

type Lch = [lightness: number, chroma: number, hue: number];

const parseHex = (colour: string | null | undefined): string | null => {
  const match = colour && /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim());
  if (!match?.[1]) return null;
  const hex = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
  return `#${hex.toLowerCase()}`;
};

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Converts a 6-digit hex colour into OKLCH `[L, C, H]`. */
export const toLch = (hex: string): Lch => {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255)) as Lch;
  const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0514 * b);
  const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b);
  const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
  const A = 1.978 * l - 2.4286 * m + 0.4506 * s;
  const B = 0.0259 * l + 0.7828 * m - 0.8087 * s;
  return [0.2105 * l + 0.7936 * m - 0.0041 * s, Math.hypot(A, B), Math.atan2(B, A)];
};

const toRgb = ([L, C, H]: Lch) => {
  const A = C * Math.cos(H);
  const B = C * Math.sin(H);
  const l = (L + 0.3963 * A + 0.2158 * B) ** 3;
  const m = (L - 0.1056 * A - 0.0639 * B) ** 3;
  const s = (L - 0.0895 * A - 1.2915 * B) ** 3;
  return [
    4.0767 * l - 3.3077 * m + 0.231 * s,
    -1.2684 * l + 2.6098 * m - 0.3413 * s,
    -0.0042 * l - 0.7034 * m + 1.7076 * s,
  ];
};

/** Reduces chroma until sRGB can display the colour, keeping the hue. */
const toHex = ([L, C, H]: Lch): string => {
  let chroma = C;
  let rgb = toRgb([L, chroma, H]);
  while (chroma > 0.002 && rgb.some((p) => p < -0.001 || p > 1.001)) rgb = toRgb([L, (chroma *= 0.94), H]);
  return `#${rgb
    .map((p) =>
      Math.round(clamp01(fromLinear(Math.max(0, p))) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
};

/** Moves lightness along `step` until `colour` meets `wanted` contrast on every one of `grounds`. */
const readable = ([L, C, H]: Lch, grounds: string[], wanted: number, step = -0.01): string => {
  let light = L;
  let hex = toHex([light, C, H]);
  while (grounds.some((g) => contrast(hex, g) < wanted) && (step > 0 ? light < 1 : light > 0)) {
    hex = toHex([(light = clamp01(light + step)), C, H]);
  }
  return hex;
};

/** Builds the light or dark palette for the open chat from the business's colours. */
export const createPalette = (primary: string, isDark = false, visitor?: string | null, business?: string | null) => {
  const brand = parseHex(primary) ?? DEFAULT_LAUNCHER.primaryColor.toLowerCase();
  const [L, C, H] = toLch(brand);
  const tint = (l: number, s: number, m: number, c = C, h = H): Lch => [l, Math.min(c * s, m), h];
  const step = isDark ? 0.01 : -0.01;

  const groundSource = parseHex(business);
  const [gL, gC, gH] = groundSource ? toLch(groundSource) : [L, C, H];
  const groundL = groundSource ? Math.max(gL, 0.96) : 0.992;
  // In light mode the ground stays light (OKLCH L >= 0.955); in dark mode the business colour gives only its hue
  const ground = toHex(
    isDark
      ? tint(0.2, 0.1, 0.014, gC, gH)
      : groundSource
        ? [groundL, Math.min(gL >= 0.96 ? gC : gC * 0.14, 0.014), gH]
        : tint(0.992, 0.02, 0.004),
  );
  const raised = isDark ? toHex(tint(0.245, 0.12, 0.018, gC, gH)) : "#ffffff";
  const well = toHex(
    tint(isDark ? 0.29 : Math.min(groundL - 0.025, 0.958), isDark ? 0.16 : 0.07, isDark ? 0.026 : 0.012, gC, gH),
  );
  const line = toHex(
    tint(isDark ? 0.37 : Math.min(groundL - 0.08, 0.895), isDark ? 0.16 : 0.1, isDark ? 0.026 : 0.018, gC, gH),
  );
  const grounds = [ground, raised, well];

  const button = paint(isDark ? readable([L, C, H], [ground], 3, 0.01) : brand, DEFAULT_LAUNCHER.primaryColor);
  const headingSource = parseHex(visitor);
  const scrim = toHex(tint(0.21, 0.04, 0.01));
  const map = isDark ? "#233026" : "#dbe7dc";

  return {
    solid: button.background,
    "on-solid": button.text,
    ground,
    raised,
    well,
    line,
    /** Edge of interactive controls: 3 to 1 (WCAG 1.4.11). */
    rim: readable(tint(isDark ? 0.5 : 0.7, 0.3, 0.04), [ground, raised], 3, step),
    ink: readable(tint(isDark ? 0.95 : 0.24, isDark ? 0.05 : 0.2, isDark ? 0.008 : 0.03), grounds, 4.5, step),
    quiet: readable(tint(isDark ? 0.7 : 0.53, 0.2, 0.025), grounds, 4.5, step),
    accent: readable([L, C, H], grounds, 4.5, step),
    heading: readable(headingSource ? toLch(headingSource) : [L, C, H], grounds, 4.5, step),
    wrong: readable([isDark ? 0.7 : 0.52, 0.17, 0.45], [...grounds, map], 4.5, step),
    "warn-bg": isDark ? "#3b2c0a" : "#fef3c7",
    "warn-line": isDark ? "#785712" : "#fcd34d",
    "warn-ink": isDark ? "#fde68a" : "#78350f",
    whatsapp: "#146c36",
    "whatsapp-icon": isDark ? "#4ade80" : "#146c36",
    scrim,
    "on-scrim": "#ffffff",
    "scrim-line": readable(tint(0.45, 0.06, 0.015), [scrim], 3, 0.01),
    shade: isDark ? "rgb(0 0 0 / 50%)" : "rgb(0 0 0 / 26%)",
    map,
  };
};

export type Palette = ReturnType<typeof createPalette>;
