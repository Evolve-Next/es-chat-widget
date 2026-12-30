type Rgb = [number, number, number];

const parse = (colour: string): Rgb | null => {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim());
  if (!match?.[1]) return null;
  const hex = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
};

const toHex = (rgb: Rgb) => `#${rgb.map((part) => part.toString(16).padStart(2, "0")).join("")}`;

/** WCAG relative luminance. */
const luminance = (rgb: Rgb): number => {
  const [r, g, b] = rgb.map((part) => {
    const c = part / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG contrast ratio of two hex colours, 1 to 21. */
export const contrast = (a: string, b: string): number => {
  const [x, y] = [a, b].map((colour) => luminance(parse(colour) ?? [0, 0, 0])) as [number, number];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/** WCAG AA for normal text. */
const READABLE = 4.5;

export interface Paint {
  background: string;
  /** Text and icons on `background`: white if it is readable, else black. One of the two always is. */
  text: string;
  /** The same hue as text or a border on white, darkened until it is readable. */
  onWhite: string;
}

/** Works out readable colours for a background the business picked. An unreadable value falls back to `fallback`. */
export const paint = (colour: string, fallback: string): Paint => {
  let rgb = parse(colour) ?? (parse(fallback) as Rgb);
  const background = toHex(rgb);
  const text = contrast(background, "#ffffff") >= READABLE ? "#ffffff" : "#000000";
  while (contrast(toHex(rgb), "#ffffff") < READABLE) rgb = rgb.map((part) => Math.floor(part * 0.92)) as Rgb;
  return { background, text, onWhite: toHex(rgb) };
};
