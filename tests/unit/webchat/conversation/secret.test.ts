// @vitest-environment node
/** What the code for files and voice notes needs from the conversation. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readFailure } from "../../../../src/webchat/contract/visitor";
import type { Tab } from "../../../webchat/world";
import { World } from "../../../webchat/world";

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => expect(world.api.violations).toEqual([]));

const talking = async (options = {}): Promise<Tab> => {
  const tab = world.tab(options);
  tab.chat.open();
  tab.chat.send("Hello");
  await world.advance(1000);
  return tab;
};
const refused = (code: string, status = 410) => readFailure(status, { code });

describe("secret", () => {
  it("is there once the API accepted the first message, and the subscribers hear of it", async () => {
    const tab = world.tab();
    const heard: (string | null)[] = [];
    tab.chat.subscribe(() => heard.push(tab.chat.secret()));
    tab.chat.send("Hello");
    await world.advance(15);
    expect(world.api.leads).toHaveLength(1);
    expect(tab.chat.secret()).toBeNull();
    await world.advance(1000);
    const { secret } = world.api.lead;
    expect(tab.chat.secret()).toBe(secret);
    expect(heard.at(-1)).toBe(secret);
    tab.reload();
    expect(tab.chat.secret()).toBe(secret);
    expect(JSON.stringify(tab.state)).not.toContain(secret);
  });

  it("is gone the moment another tab resets, before any event arrives", async () => {
    const [one, other] = [await talking(), world.tab()];
    const heard: (string | null)[] = [];
    other.chat.subscribe(() => heard.push(other.chat.secret()));
    expect(other.chat.secret()).toBe(one.chat.secret());
    one.chat.reset();
    expect(other.chat.secret()).toBeNull();
    expect(heard.at(-1)).toBeNull();
    one.chat.send("A new start");
    await world.advance(1000);
    expect(heard.at(-1)).toBe(world.api.leads[1]!.secret);
  });
});

describe("reportFailure", () => {
  it.each([
    ["CONVERSATION_EXPIRED", "expired"],
    ["CONVERSATION_REVOKED", "revoked"],
    ["INVALID_CREDENTIAL", "revoked"],
  ])("%s ends the conversation, also while minimised", async (code, reason) => {
    for (const isOpen of [true, false]) {
      world = new World();
      const tab = await talking();
      if (!isOpen) tab.chat.minimise();
      tab.chat.reportFailure(refused(code), tab.chat.secret()!);
      expect(tab.state).toMatchObject({ phase: "welcome", items: [], ended: { reason, drafts: [] } });
      expect(tab.chat.secret()).toBeNull();
      await world.advance(1000);
      expect(world.storage.size).toBe(0);
      expect(tab.socketsOpen).toBe(0);
    }
  });

  it.each([
    ["CHANNEL_DISABLED", "hidden"],
    ["ORIGIN_NOT_ALLOWED", "hidden"],
    ["WIDGET_UPDATE_REQUIRED", "outdated"],
  ])("%s ends Web chat for this page, and keeps the conversation", async (code, phase) => {
    for (const isOpen of [true, false]) {
      world = new World();
      const tab = await talking();
      const secret = tab.chat.secret()!;
      if (!isOpen) tab.chat.minimise();
      tab.chat.reportFailure(refused(code, 403), secret);
      expect(tab.state.phase).toBe(phase);
      expect(tab.chat.secret()).toBeNull();
      const asked = world.api.requests.length;
      await world.advance(120_000);
      expect(world.api.requests).toHaveLength(asked);
      tab.reload();
      expect(tab.chat.secret()).toBe(secret);
    }
  });

  it("an answer about an older conversation, or one that ends nothing, changes nothing", async () => {
    const tab = await talking();
    const old = tab.chat.secret()!;
    tab.chat.reset();
    tab.chat.send("A new start");
    await world.advance(1000);
    const before = tab.state;
    tab.chat.reportFailure(refused("CONVERSATION_REVOKED"), old);
    for (const code of ["UPLOADS_DISABLED", "FILE_TOO_LARGE", "UPLOAD_RATE_LIMITED", "FILE_NOT_FOUND"]) {
      tab.chat.reportFailure(refused(code, 422), tab.chat.secret()!);
    }
    tab.chat.reportFailure(readFailure(401, null), tab.chat.secret()!);
    expect(tab.state).toBe(before);
  });
});
