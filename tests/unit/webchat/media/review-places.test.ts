// @vitest-environment node
/** From the independent review: the two places per Lead are shared by all tabs and pages of the Visitor. */
import { expect, it } from "vitest";

import { MediaTab, pdf } from "../../../webchat/media-world";
import { World } from "../../../webchat/world";

it("C2 a file in a second tab waits for the slow transfers of the first one, and does not fail", async () => {
  const world = new World();
  const first = new MediaTab(world);
  await first.start();
  const second = new MediaTab(world);
  second.tab.chat.open();
  await world.advance(1000);
  // Two transfers that take longer than two and a half minutes
  first.stalls = true;
  first.media.uploads.add([{ file: pdf("1.pdf") }, { file: pdf("2.pdf") }]);
  await world.advance(100);
  second.media.uploads.add([{ file: pdf("3.pdf") }]);
  await world.advance(200_000);
  expect(first.uploads.map(({ state }) => state)).toEqual(["uploading", "uploading"]);
  expect(second.uploads.map(({ failure }) => failure)).toEqual([null]);
});
