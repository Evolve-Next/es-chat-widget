// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { World } from "../../../webchat/world";

let world: World;
beforeEach(() => {
  world = new World();
  world.api.business.needsVerification = true;
});
afterEach(() => expect(world.api.violations).toEqual([]));

const starts = () => world.api.requests.filter(({ path }) => path.endsWith("/conversations"));

describe("the bot check", () => {
  it("runs only when the API asks for it, and repeats the same start with the proof", async () => {
    const tab = world.tab();
    tab.chat.open();
    await world.advance(60_000);
    expect(tab.challenges).toEqual([]);
    const key = tab.chat.send("Hello");
    await world.advance(1000);
    expect(tab.challenges).toEqual(["<public-site-key>"]);
    expect(tab.states.some(({ isVerifying }) => isVerifying)).toBe(true);
    expect(tab.state).toMatchObject({ isVerifying: false, items: [{ key, status: "sent" }] });
    const [first, second, ...rest] = starts();
    expect(rest).toEqual([]);
    expect(second!.headers.authorization).toBe(first!.headers.authorization);
    expect(second!.body).toEqual({
      ...(first!.body as object),
      verification: { provider: "turnstile", token: "0.proof-0" },
    });
    tab.chat.send("No check for this one");
    await world.advance(1000);
    expect(tab.challenges).toHaveLength(1);
    expect(world.api.lead.messages).toHaveLength(2);
  });

  it("the accepted answer gets lost: recovers the message without another check", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("Hello");
    await world.advance(25);
    world.lose("response", "POST /conversations");
    await world.advance(10_000);
    expect(tab.texts).toEqual(["Hello"]);
    expect(tab.challenges).toHaveLength(1);
    expect(starts().map(({ status }) => status)).toEqual([403, 201, 201]);
    expect(world.api.lead.messages).toHaveLength(1);
  });

  it("the request with the proof gets lost: a proof works once, so the next attempt has another", async () => {
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("Hello");
    await world.advance(15);
    world.lose("request", "POST /conversations");
    await world.advance(10_000);
    expect(tab.texts).toEqual(["Hello"]);
    expect(tab.challenges).toHaveLength(2);
    expect(world.api.usedProofs.size).toBe(1);
  });

  it.each([
    ["finds a robot", async () => Promise.reject(new Error("no"))],
    ["never answers", () => new Promise<string>(() => {})],
    ["gives a proof that the API refuses", async () => "0.wrong"],
  ])("%s: keeps the text, starts nothing, and can be tried again", async (_, challenge) => {
    let works = false;
    const tab = world.tab({
      challenge: async () => {
        if (!works) return challenge();
        world.api.proofs.add("0.right");
        return "0.right";
      },
    });
    tab.chat.open();
    const key = tab.chat.send("Hello")!;
    await world.advance(120_000);
    expect(tab.state).toMatchObject({
      isVerifying: false,
      items: [{ key, status: "failed", failure: "VERIFICATION_FAILED", canRetry: true, content: { text: "Hello" } }],
    });
    expect(world.api.leads).toEqual([]);
    const asked = starts().length;
    await world.advance(120_000);
    expect(starts()).toHaveLength(asked);
    works = true;
    tab.chat.retry(key);
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello"]);
    expect(world.api.leads).toHaveLength(1);
  });

  it("a proof that comes after a reset starts nothing", async () => {
    let solve: (proof: string) => void = () => {};
    const tab = world.tab({ challenge: () => new Promise((resolve) => (solve = resolve)) });
    tab.chat.open();
    tab.chat.send("Hello");
    await world.advance(1000);
    tab.chat.reset();
    solve("0.late");
    await world.advance(60_000);
    expect(starts()).toHaveLength(1);
    expect(tab.state).toMatchObject({ phase: "welcome", items: [], isVerifying: false });
  });

  it("resuming needs no check", async () => {
    world.api.business.needsVerification = false;
    const tab = world.tab();
    tab.chat.open();
    tab.chat.send("Hello");
    await world.advance(1000);
    world.api.business.needsVerification = true;
    tab.reload();
    tab.chat.open();
    await world.advance(1000);
    expect(tab.texts).toEqual(["Hello"]);
    expect(tab.challenges).toEqual([]);
  });
});
