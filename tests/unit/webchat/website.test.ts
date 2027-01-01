import { expect, it } from "vitest";

import { readWebsite } from "../../../src/webchat/app/website";

it("uses the first opaque enough background and compares white and black contrast", () => {
  const grey = (level: number, alpha = 255) => new Uint8ClampedArray([level, level, level, alpha]);
  expect(readWebsite([grey(117, 128), grey(255)], "light", false)).toBe(true);
  expect(readWebsite([grey(118), grey(0)], "dark", true)).toBe(false);
  expect(readWebsite([grey(255, 127), grey(0)], "normal", false)).toBe(true);
  expect(readWebsite([], "normal", true)).toBe(false);
  expect(readWebsite([], "light dark", true)).toBe(true);
  expect(readWebsite([], "dark light", false)).toBe(false);
});
