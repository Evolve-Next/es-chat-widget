import { describe, expect, it } from "vitest";

import { contrast, paint } from "../../../src/webchat/colour";

const FALLBACK = "#2563EB";

describe("paint", () => {
  it("measures contrast as WCAG does", () => {
    expect(contrast("#000", "#fff")).toBeCloseTo(21);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });

  it("handles dark, middle and light primary colours with at least 4.5 contrast", () => {
    // Dark: colour stays, white text
    const dark = paint("#2563EB", FALLBACK);
    expect(dark).toEqual({ background: "#2563eb", text: "#ffffff", onWhite: "#2563eb" });
    expect(contrast(dark.background, dark.text)).toBeGreaterThanOrEqual(4.5);

    // Middle (white contrast between 3 and 4.5): deepened until white reaches 4.5
    expect(contrast("#16a34a", "#ffffff")).toBeGreaterThanOrEqual(3);
    expect(contrast("#16a34a", "#ffffff")).toBeLessThan(4.5);
    const middle = paint("#16A34A", FALLBACK);
    expect(middle.background).not.toBe("#16a34a");
    expect(middle.background).toBe(middle.onWhite);
    expect(middle.text).toBe("#ffffff");
    expect(contrast(middle.background, middle.text)).toBeGreaterThanOrEqual(4.5);

    // Light (white contrast below 3): colour stays, text is darkened in the same hue
    const light = paint("#FDE047", FALLBACK);
    expect(light.background).toBe("#fde047");
    expect(light.text).not.toBe("#ffffff");
    expect(light.text).not.toBe("#000000");
    expect(contrast(light.background, light.text)).toBeGreaterThanOrEqual(4.5);
  });

  it("is readable for every colour", () => {
    for (let r = 0; r < 256; r += 15)
      for (let g = 0; g < 256; g += 15)
        for (let b = 0; b < 256; b += 15) {
          const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
          const colours = paint(hex, FALLBACK);
          expect(contrast(colours.background, colours.text)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(colours.onWhite, "#ffffff")).toBeGreaterThanOrEqual(4.5);
        }
  });

  it("accepts short hex and falls back on anything else", () => {
    expect(paint("#0a8", FALLBACK).background).toBe("#00aa88");
    for (const value of ["", "red", "#12", "url(https://evil.test)"]) {
      expect(paint(value, FALLBACK).background).toBe("#2563eb");
    }
  });
});
