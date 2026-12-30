import { describe, expect, it } from "vitest";

import { contrast, paint } from "../../../src/webchat/colour";

const FALLBACK = "#2563EB";

describe("paint", () => {
  it("measures contrast as WCAG does", () => {
    expect(contrast("#000", "#fff")).toBeCloseTo(21);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });

  it("puts white on dark colours and black on light ones", () => {
    expect(paint("#2563EB", FALLBACK).text).toBe("#ffffff");
    expect(paint("#FDE047", FALLBACK).text).toBe("#000000");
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
