import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSound } from "../../../src/webchat/app/sound";

const KEY = "es-webchat-muted";
let contexts: FakeContext[] = [];
let isRefused = false;

/** As much of Web Audio as a sound needs. */
class FakeContext {
  currentTime = 0;
  destination = {};
  started = 0;
  resume = vi.fn(() => (isRefused ? Promise.reject(new Error("not allowed")) : Promise.resolve()));
  suspend = vi.fn(() => Promise.resolve());
  createGain = () => ({ connect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } });
  createOscillator = () => ({
    connect() {},
    frequency: { setValueAtTime() {} },
    addEventListener() {},
    start: () => void this.started++,
    stop() {},
  });

  constructor() {
    contexts.push(this);
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const played = () => contexts.reduce((sum, { started }) => sum + started, 0);

beforeEach(() => {
  contexts = [];
  isRefused = false;
  localStorage.clear();
  vi.stubGlobal("AudioContext", FakeContext);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sound", () => {
  it("is allowed once, when the Visitor does something, and then rests until it is needed", async () => {
    const sound = createSound();
    sound.allow();
    sound.allow();
    await settle();
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.resume).toHaveBeenCalledOnce();
    expect(contexts[0]!.suspend).toHaveBeenCalledOnce();
    expect(played()).toBe(0);
    sound.play();
    await settle();
    expect(contexts).toHaveLength(1);
    expect(played()).toBe(1);
  });

  it("is silent while it is off, also when another tab switched it off", async () => {
    const [sound, other] = [createSound(), createSound()];
    sound.setMuted(true);
    for (const each of [sound, other]) {
      expect(each.isMuted()).toBe(true);
      each.play();
    }
    await settle();
    expect(played()).toBe(0);
    other.setMuted(false);
    expect(localStorage.getItem(KEY)).toBeNull();
    sound.play();
    await settle();
    expect(played()).toBe(1);
  });

  it("stays off for this page in a browser that stores nothing", async () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    });
    const sound = createSound();
    expect(sound.isMuted()).toBe(false);
    sound.setMuted(true);
    sound.play();
    await settle();
    expect(sound.isMuted()).toBe(true);
    expect(played()).toBe(0);
  });

  it("says nothing before the Visitor has touched the page, or when the browser refuses", async () => {
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false } });
    const sound = createSound();
    sound.play();
    await settle();
    expect(contexts).toHaveLength(0);
    vi.stubGlobal("navigator", {});
    isRefused = true;
    sound.play();
    await settle();
    expect(played()).toBe(0);
  });
});
