import { afterEach, describe, expect, it, vi } from "vitest";

import { createMotion, MOVE_EASE, MOVE_MS, runAnimation } from "../../../src/webchat/app/motion";

const mockMatchMedia = (reduced: { value: boolean }) => {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("prefers-reduced-motion") ? reduced.value : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
};

const fakeAnimate = () => {
  const created: {
    el: Element;
    frames: Keyframe[];
    options: KeyframeAnimationOptions;
    anim: {
      playState: string;
      playbackRate: number;
      cancel: ReturnType<typeof vi.fn>;
      onfinish: (() => void) | null;
      finish(): void;
    };
  }[] = [];
  const fn = vi.fn(function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const anim = {
      playState: "running",
      playbackRate: 1,
      cancel: vi.fn(() => {
        anim.playState = "idle";
      }),
      onfinish: null as (() => void) | null,
      finish() {
        anim.playState = "finished";
        anim.onfinish?.();
      },
    };
    created.push({ el: this, frames, options, anim });
    return anim as unknown as Animation;
  });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, writable: true, value: fn });
  return {
    created,
    restore() {
      Reflect.deleteProperty(Element.prototype, "animate");
    },
  };
};

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("runAnimation", () => {
  it("uses 340 ms and the shared curve by default, reads reduced motion live, and handles missing animate", () => {
    const el = document.createElement("div");
    const reduced = { value: false };
    mockMatchMedia(reduced);

    // Without Element.prototype.animate
    const original = Element.prototype.animate;
    Object.defineProperty(Element.prototype, "animate", { configurable: true, writable: true, value: undefined });
    expect(runAnimation(el, [{ opacity: 0 }, {}])).toBeNull();

    const stub = fakeAnimate();
    try {
      const anim = runAnimation(el, [{ opacity: 0 }, {}]);
      expect(anim).not.toBeNull();
      expect(stub.created[0]!.options).toMatchObject({ duration: MOVE_MS, easing: MOVE_EASE, delay: 0 });

      // Flipping reduced motion live immediately stops new animations
      reduced.value = true;
      expect(runAnimation(el, [{ opacity: 0 }, {}])).toBeNull();
      reduced.value = false;
      expect(runAnimation(el, [{ opacity: 0 }, {}])).not.toBeNull();
    } finally {
      stub.restore();
      if (original) Object.defineProperty(Element.prototype, "animate", { configurable: true, value: original });
    }
  });
});

describe("createMotion", () => {
  const rect = (x: number, y: number, w: number, h: number) =>
    ({
      left: x,
      top: y,
      right: x + w,
      bottom: y + h,
      width: w,
      height: h,
      x,
      y,
      toJSON: () => ({}),
    }) as DOMRect;

  it("flies a heading on an aria-hidden layer, restores opacity on landing, and cleans up on interruption", () => {
    const reduced = { value: false };
    mockMatchMedia(reduced);
    const stub = fakeAnimate();
    try {
      const panel = document.createElement("div");
      const view = document.createElement("div");
      const inner = document.createElement("div");
      panel.append(view);
      view.append(inner);
      document.body.append(panel);

      panel.getBoundingClientRect = () => rect(0, 0, 460, 800);
      view.getBoundingClientRect = () => rect(0, 60, 460, 660);

      const onLand = vi.fn();
      const motion = createMotion(panel, view, inner, onLand);
      const flight = panel.querySelector<HTMLElement>(".flight")!;
      expect(flight.getAttribute("aria-hidden")).toBe("true");

      const source = document.createElement("textarea");
      source.getBoundingClientRect = () => rect(40, 720, 340, 44);
      motion.pick(source);

      const row = document.createElement("div");
      row.className = "message visitor heading";
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      bubble.textContent = "Delivery times?";
      bubble.getBoundingClientRect = () => rect(32, 84, 396, 31);
      row.append(bubble);
      inner.append(row);

      motion.fly(row, "k1", 180);
      expect(motion.flying()).toBe("k1");
      expect(bubble.style.opacity).toBe("0");
      expect(flight.querySelector(".fly")!.textContent).toBe("Delivery times?");
      // Both inner glide and flying clone use 340 ms and the same curve
      expect(stub.created).toHaveLength(2);
      expect(stub.created[0]!.options).toMatchObject({ duration: 340, easing: MOVE_EASE });
      expect(stub.created[1]!.options).toMatchObject({ duration: 340, easing: MOVE_EASE });

      // Landing removes the clone, restores real bubble opacity and notifies
      stub.created[1]!.anim.finish();
      expect(motion.flying()).toBeNull();
      expect(bubble.style.opacity).toBe("");
      expect(flight.childElementCount).toBe(0);
      expect(onLand).toHaveBeenCalledOnce();

      // Interruption cancels running animations and leaves no clone or timer behind
      motion.pick(source);
      motion.fly(row, "k2", 120);
      expect(motion.flying()).toBe("k2");
      motion.stop(false, true);
      expect(motion.flying()).toBeNull();
      expect(bubble.style.opacity).toBe("");
      expect(flight.childElementCount).toBe(0);
      expect(stub.created[3]!.anim.cancel).toHaveBeenCalled();
    } finally {
      stub.restore();
    }
  });

  it("closes choices on a copy with stripped ids and never mutates the real list", () => {
    mockMatchMedia({ value: false });
    const stub = fakeAnimate();
    try {
      const panel = document.createElement("div");
      const view = document.createElement("div");
      const inner = document.createElement("div");
      panel.append(view);
      view.append(inner);
      document.body.append(panel);
      panel.getBoundingClientRect = () => rect(0, 0, 460, 800);
      view.getBoundingClientRect = () => rect(0, 60, 460, 660);

      const choices = document.createElement("div");
      choices.className = "choices";
      choices.getBoundingClientRect = () => rect(32, 120, 396, 200);
      const heading = document.createElement("h3");
      heading.id = "section-1";
      heading.textContent = "Plans";
      heading.getBoundingClientRect = () => rect(32, 120, 396, 30);
      const first = document.createElement("button");
      first.className = "choice";
      first.textContent = "Basic";
      first.getBoundingClientRect = () => rect(32, 150, 396, 48);
      const second = document.createElement("button");
      second.className = "choice";
      second.textContent = "Pro";
      second.getBoundingClientRect = () => rect(32, 198, 396, 48);
      choices.append(heading, first, second);
      inner.append(choices);

      const motion = createMotion(panel, view, inner, () => {});
      motion.pick(second, true);

      // Real list is untouched
      expect(heading.id).toBe("section-1");
      expect(first.style.visibility).toBe("");
      expect(second.style.visibility).toBe("");
      // Copy on flight has no duplicate ids and fades other rows in place over 100 ms without moving them
      const closing = panel.querySelector(".flight .closing")!;
      expect(closing).not.toBeNull();
      expect(closing.querySelector("[id]")).toBeNull();
      expect(stub.created.every((c) => c.options.duration === 100)).toBe(true);
      expect(stub.created.every((c) => c.frames.every((f) => f.transform === undefined))).toBe(true);
      motion.stop(false, true);
      expect(panel.querySelector(".flight .closing")).toBeNull();
    } finally {
      stub.restore();
    }
  });

  it("clamps horizontal travel so calendar words stay inside the page in LTR and RTL", () => {
    mockMatchMedia({ value: false });
    const stub = fakeAnimate();
    try {
      const panel = document.createElement("div");
      const view = document.createElement("div");
      const inner = document.createElement("div");
      panel.append(view);
      view.append(inner);
      document.body.append(panel);
      panel.getBoundingClientRect = () => rect(0, 0, 390, 844);
      view.getBoundingClientRect = () => rect(0, 60, 390, 700);
      const motion = createMotion(panel, view, inner, () => {});

      const row = document.createElement("div");
      row.className = "message visitor heading";
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      bubble.textContent = "Friday - 15/01/2027";
      bubble.getBoundingClientRect = () => rect(24, 90, 342, 31);
      row.append(bubble);
      inner.append(row);

      // Simulate rendered text width of 180 px inside the 342 px column
      const origRange = document.createRange.bind(document);
      let textRect = rect(24, 90, 180, 31);
      vi.spyOn(document, "createRange").mockImplementation(() => {
        const r = origRange();
        r.getBoundingClientRect = () => textRect;
        return r;
      });

      // LTR: day button on the far right (322..366) -> clamped to max x = 366 - 204 = 162
      const rightDay = document.createElement("button");
      rightDay.getBoundingClientRect = () => rect(322, 300, 44, 44);
      motion.pick(rightDay);
      motion.fly(row, "ltr-day", 0);
      expect(stub.created.at(-1)!.frames[0]!.transform).toBe("translate(162px,216.5px)");
      motion.stop(false, true);

      // RTL: text is right-aligned (186..366), day button on the far left (24..68) -> clamped to min x = 24 - 186 = -162
      bubble.style.direction = "rtl";
      textRect = rect(186, 90, 180, 31);
      const leftDay = document.createElement("button");
      leftDay.getBoundingClientRect = () => rect(24, 300, 44, 44);
      motion.pick(leftDay);
      motion.fly(row, "rtl-day", 0);
      expect(stub.created.at(-1)!.frames[0]!.transform).toBe("translate(-162px,216.5px)");
      motion.stop(false, true);
    } finally {
      stub.restore();
    }
  });
});
