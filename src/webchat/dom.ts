export const element = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text?: string,
  attrs: Record<string, string> = {},
): HTMLElementTagNameMap[K] => {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
};

export const safeLink = (value: string | null | undefined, protocols = ["https:"]): string | null => {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return protocols.includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
};

export const color = (value: string | undefined, fallback: string): string =>
  value && /^#[\da-f]{6}$/i.test(value) ? value : fallback;

export const contrast = (hex: string): string => {
  const rgb = hex
    .slice(1)
    .match(/../g)
    ?.map((v) => parseInt(v, 16) / 255) ?? [0, 0, 0];
  const channels = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]! > 0.179 ? "#111827" : "#ffffff";
};
