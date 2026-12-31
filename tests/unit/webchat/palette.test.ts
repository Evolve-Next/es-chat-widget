import { describe, expect, it } from "vitest";

import { contrast } from "../../../src/webchat/colour";
import type { Palette } from "../../../src/webchat/palette";
import { createPalette, toLch } from "../../../src/webchat/palette";

const COLOURS = [
  "#000000",
  "#002d5b",
  "#003b71",
  "#00529b",
  "#0062ff",
  "#008eb0",
  "#009456",
  "#00a99d",
  "#00cd39",
  "#00d981",
  "#011012",
  "#011e8d",
  "#0147e3",
  "#0699e2",
  "#06aee6",
  "#080808",
  "#0a2741",
  "#0b0f19",
  "#0c0c0e",
  "#0d0d0d",
  "#0d347e",
  "#0f172a",
  "#0f5833",
  "#0fb9a8",
  "#101828",
  "#1057db",
  "#10b981",
  "#111716",
  "#111827",
  "#112ff3",
  "#11b0ee",
  "#12573a",
  "#12b0ee",
  "#130e02",
  "#1486c5",
  "#17115c",
  "#171717",
  "#181414",
  "#192abb",
  "#1937ab",
  "#1a1a1a",
  "#1b2a44",
  "#1b3058",
  "#1e443d",
  "#1e4d6b",
  "#1f2937",
  "#20233c",
  "#2025ac",
  "#2050ac",
  "#212121",
  "#212529",
  "#216724",
  "#231f20",
  "#237318",
  "#2563eb",
  "#25d366",
  "#266256",
  "#268378",
  "#26e874",
  "#27ae60",
  "#2a80c7",
  "#2c2c2c",
  "#2d8d3f",
  "#2e5b3e",
  "#2e9e3a",
  "#325f92",
  "#333333",
  "#35b3fd",
  "#374151",
  "#38ae28",
  "#3b3fb7",
  "#3d8aff",
  "#3e3e3e",
  "#424bc0",
  "#430909",
  "#461874",
  "#46c656",
  "#475467",
  "#475569",
  "#48b673",
  "#495057",
  "#4a2312",
  "#4a4a4a",
  "#4b04f3",
  "#4b5563",
  "#4d4d4d",
  "#4e7060",
  "#4f46e5",
  "#555555",
  "#58b530",
  "#5d4037",
  "#60a5fa",
  "#63dfeb",
  "#644973",
  "#666666",
  "#666cff",
  "#667085",
  "#676cf6",
  "#67dbb5",
  "#697180",
  "#6aaebd",
  "#6b7280",
  "#6c757d",
  "#757575",
  "#7602fb",
  "#77cc46",
  "#7c3aed",
  "#7d7a7a",
  "#7e191b",
  "#7f56d9",
  "#808080",
  "#8a8a8a",
  "#8b5cf6",
  "#8e8e8e",
  "#8ee01a",
  "#8f3232",
  "#9792a0",
  "#999999",
  "#9a9187",
  "#9ca3af",
  "#a42829",
  "#a9124c",
  "#adb5bd",
  "#b4552d",
  "#c65d45",
  "#c97fc9",
  "#cbf2f7",
  "#cc0000",
  "#d1b31f",
  "#da6777",
  "#df9c03",
  "#e31e24",
  "#e40521",
  "#e47e82",
  "#e65100",
  "#e67e22",
  "#e8a91a",
  "#e8e83d",
  "#e9300f",
  "#e9ecef",
  "#ed1c24",
  "#ed713d",
  "#ef3428",
  "#ef7e7a",
  "#f06f73",
  "#f0c4b9",
  "#f0cdcd",
  "#f1090d",
  "#f26522",
  "#f2e9e9",
  "#f2efec",
  "#f2f2f2",
  "#f2f4f7",
  "#f30303",
  "#f4f4f4",
  "#f56909",
  "#f58220",
  "#f59a05",
  "#f5a623",
  "#f5f5f5",
  "#f7c52b",
  "#f7eae3",
  "#f7f3f1",
  "#f7f4ef",
  "#f8d9d4",
  "#f8f8f8",
  "#f8f9fa",
  "#f8fafc",
  "#f9a825",
  "#f9c22e",
  "#f9f6f2",
  "#f9f9f9",
  "#f9fafb",
  "#fa5858",
  "#faf3f3",
  "#fbfff8",
  "#fc0109",
  "#fcfbf9",
  "#fdfdfd",
  "#fe0105",
  "#fefafa",
  "#ff2d78",
  "#ffc107",
  "#ffcb00",
  "#ffcc00",
  "#ffd989",
  "#ffda87",
  "#fff4e0",
  "#fff7f5",
  "#fff8d8",
  "#fff8e1",
  "#ffffff",
] as const;

/** Light, middle, strong, black and white samples for visitor and business colour checks. */
const SAMPLES = [
  "#ffffff",
  "#fdfdfd",
  "#fff8d8",
  "#f2e9e9",
  "#cbf2f7",
  "#63dfeb",
  "#ffcb00",
  "#757575",
  "#2563eb",
  "#266256",
  "#f1090d",
  "#4b04f3",
  "#000000",
] as const;

const expectReadable = (palette: Palette, isDark: boolean, label: string) => {
  const grounds = [palette.ground, palette.raised, palette.well];
  // Light mode ground stays nearly white (OKLCH L >= 0.985); dark mode stays dark
  if (isDark) expect(toLch(palette.ground)[0], `${label} ground lightness`).toBeLessThanOrEqual(0.25);
  else expect(toLch(palette.ground)[0], `${label} ground lightness`).toBeGreaterThanOrEqual(0.985);

  // Text: at least 4.5 to 1
  expect(contrast(palette.solid, palette["on-solid"]), `${label} on-solid`).toBeGreaterThanOrEqual(4.5);
  expect(contrast(palette["warn-ink"], palette["warn-bg"]), `${label} warn`).toBeGreaterThanOrEqual(4.5);
  expect(contrast(palette["on-scrim"], palette.whatsapp), `${label} whatsapp`).toBeGreaterThanOrEqual(4.5);
  expect(contrast(palette["on-scrim"], palette.scrim), `${label} scrim`).toBeGreaterThanOrEqual(4.5);
  for (const surface of grounds) {
    expect(contrast(palette.ink, surface), `${label} ink on ${surface}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.quiet, surface), `${label} quiet on ${surface}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.accent, surface), `${label} accent on ${surface}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.heading, surface), `${label} heading on ${surface}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.wrong, surface), `${label} wrong on ${surface}`).toBeGreaterThanOrEqual(4.5);
  }

  // Icons and edges: at least 3 to 1
  if (isDark)
    expect(contrast(palette.solid, palette.ground), `${label} solid on dark ground`).toBeGreaterThanOrEqual(3);
  for (const surface of [palette.ground, palette.raised]) {
    expect(contrast(palette.rim, surface), `${label} rim on ${surface}`).toBeGreaterThanOrEqual(3);
  }
  expect(contrast(palette.wrong, palette.map), `${label} map pin`).toBeGreaterThanOrEqual(3);
  expect(contrast(palette["scrim-line"], palette.scrim), `${label} scrim-line`).toBeGreaterThanOrEqual(3);
};

describe("createPalette", () => {
  for (const isDark of [false, true]) {
    const mode = isDark ? "dark" : "light";

    it(`meets text (4.5) and icon/edge (3) contrast for all 192 primary colours (${mode})`, () => {
      expect(COLOURS).toHaveLength(192);
      for (const primary of COLOURS) {
        expectReadable(createPalette(primary, isDark), isDark, `${mode} primary=${primary}`);
      }
    });

    it(`stays readable for light, middle, strong, black and white visitor and business colours (${mode})`, () => {
      for (const primary of ["#2563eb", "#ffcb00", "#000000", "#ffffff", "#f1090d"]) {
        for (const visitor of SAMPLES) {
          for (const business of SAMPLES) {
            expectReadable(
              createPalette(primary, isDark, visitor, business),
              isDark,
              `${mode} primary=${primary} visitor=${visitor} business=${business}`,
            );
          }
        }
      }
    });
  }

  it("derives the ground from primary when business colour is null, and keeps only the hue when set", () => {
    const derived = createPalette("#2563eb", false, null, null);
    const warm = createPalette("#2563eb", false, null, "#f59a05");
    const grey = createPalette("#2563eb", false, null, "#757575");
    expect(derived.ground).not.toBe(warm.ground);
    expect(toLch(warm.ground)[0]).toBeGreaterThanOrEqual(0.985);
    expect(toLch(grey.ground)[0]).toBeGreaterThanOrEqual(0.985);
  });

  it("uses visitor colour for headings and falls back cleanly on invalid inputs", () => {
    const custom = createPalette("#2563eb", false, "#009456", null);
    const plain = createPalette("#2563eb", false, null, null);
    expect(custom.heading).not.toBe(plain.heading);
    expectReadable(createPalette("not-a-colour", false, "bad", "also-bad"), false, "invalid light");
    expectReadable(createPalette("not-a-colour", true, "bad", "also-bad"), true, "invalid dark");
    expectReadable(createPalette("#0a8", false, "#f00", "#000"), false, "short hex");
  });
});

it("gives a button an edge only where its colour is lost on the white around it", () => {
  for (const colour of ["#ffffff", "#fcfbf9", "#f8fafc"]) {
    const { edge, rim, raised } = createPalette(colour);
    expect(edge).toBe(rim);
    expect(contrast(edge, raised)).toBeGreaterThanOrEqual(3);
  }
  for (const colour of ["#ffd54f", "#2563eb", "#000000"]) expect(createPalette(colour).edge).toBe("transparent");
  expect(createPalette("#ffffff", true).edge).toBe("transparent");
});
