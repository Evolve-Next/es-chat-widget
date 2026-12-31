import { h } from "../../core/dom";

/** Everything that changes its place together takes this duration and curve. */
export const MOVE_MS = 340;
const FADE_MS = 100;
export const MOVE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const CLOSING = ".choice, .starter, h3, thead, td, .zone";
const RISE: Keyframe[] = [{ opacity: 0, transform: "translateY(6px)" }, {}];

/** Checked at the moment of each animation, never cached once. */
const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;

/** Runs one Web Animation; returns null under reduced motion or where `animate` is missing. */
export const runAnimation = (
  element: Element,
  frames: Keyframe[],
  duration = MOVE_MS,
  delay = 0,
  easing = MOVE_EASE,
  fill: FillMode = "backwards",
): Animation | null => {
  if (reduced() || typeof element.animate !== "function") return null;
  const anim = element.animate(frames, { duration, delay, easing, fill });
  anim.finished?.catch(() => {});
  return anim;
};

const box = (el: Element) => el.getBoundingClientRect();
const all = (root: Element, selector = CLOSING) => [...root.querySelectorAll<HTMLElement>(selector)];

export const createMotion = (panel: HTMLElement, view: HTMLElement, inner: HTMLElement, onLand: () => void) => {
  const flight = h("div", { className: "flight", attrs: { "aria-hidden": "true" } });
  panel.append(flight);
  const lay = (el: HTMLElement, left: number, top: number, width: number, height: number) => {
    const p = box(panel);
    el.style.cssText = `left:${left - p.left}px;top:${top - p.top}px;width:${width}px;height:${height}px`;
    flight.append(el);
  };

  const anims: Animation[] = [];
  let hiddenSaid: HTMLElement | null = null;
  let flyingKey: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cameFrom: DOMRect | null = null;
  let hasClosing = false;
  let shade: HTMLElement | null = null;
  const clearShade = () => {
    shade?.remove();
    shade = null;
  };

  const go = (el: Element, frames: Keyframe[], ms = MOVE_MS, delay = 0, easing = MOVE_EASE, fill?: FillMode) => {
    const anim = runAnimation(el, frames, ms, delay, easing, fill);
    if (anim) anims.push(anim);
    return anim;
  };

  const stop = (notify = false, allAnims = false) => {
    const wasFlying = flyingKey !== null;
    flyingKey = null;
    hasClosing = false;
    clearTimeout(timer);
    timer = undefined;
    for (const anim of anims.splice(0)) anim.cancel();
    inner.style.paddingBottom = "";
    flight.replaceChildren();
    clearShade();
    if (hiddenSaid) {
      hiddenSaid.style.opacity = "";
      hiddenSaid = null;
    }
    if (allAnims) {
      cameFrom = null;
      panel.getAnimations?.({ subtree: true }).forEach((anim) => anim.cancel());
    }
    if (wasFlying && notify) onLand();
  };

  /** Fades unchosen choices/dates/starters in place before the chosen words fly across their area. */
  const closeRows = (chosen: HTMLElement): boolean => {
    const group = chosen.closest<HTMLElement>(".choices, .starters");
    const target = chosen.closest<HTMLElement>(".choice, .starter, td");
    if (!group || !target) return false;
    const v = box(view);
    const c = box(group);
    const top = Math.max(c.top, v.top);
    const bottom = Math.min(c.bottom, v.bottom);
    if (bottom <= top) return false;

    const originals = all(group);
    const hit = originals.indexOf(target);
    const copy = group.cloneNode(true) as HTMLElement;
    all(copy, "[id]").forEach((n) => n.removeAttribute("id"));
    copy.style.marginTop = `${c.top - top}px`;
    const layer = h("div", { className: "closing" }, [copy]);
    lay(layer, c.left, top, c.width, bottom - top);

    const copies = all(copy);
    if (typeof copy.animate !== "function") {
      layer.remove();
      return false;
    }
    copies.forEach((item, i) => {
      go(item, [{ opacity: 1 }, { opacity: 0 }], FADE_MS, 0, i === hit ? "steps(1,end)" : "ease-out", "both");
    });
    return copies.length > 0;
  };

  return {
    flying: () => flyingKey,
    hasOrigin: () => cameFrom !== null,
    pick(source: HTMLElement | null, close = false) {
      if (!source) {
        cameFrom = null;
        if (!flyingKey && flight.childElementCount) stop();
        return;
      }
      stop();
      cameFrom = null;
      if (reduced() || typeof panel.animate !== "function") return;
      const rect = box(source);
      if (!rect.width && !rect.height) return;
      cameFrom = rect;
      if (close) hasClosing = closeRows(source);
    },
    fly(row: HTMLElement, key: string, shift: number) {
      const from = cameFrom;
      const delay = hasClosing ? FADE_MS : 0;
      cameFrom = null;
      hasClosing = false;
      const said = row.querySelector<HTMLElement>(".bubble");
      if (!said || !from || reduced()) return;
      const to = box(said);
      if (!to.width && !to.height) return;

      const holder = said.cloneNode(true) as HTMLElement;
      holder.dir = getComputedStyle(said).direction;
      holder.className = `bubble fly${row.classList.contains("long") ? " long" : ""}`;
      lay(holder, to.left, to.top, to.width, to.height);

      const range = document.createRange();
      range.selectNodeContents(holder);
      const content = range.getBoundingClientRect();
      const text = content.width > 0 ? content : to;
      const rawX = holder.dir === "rtl" ? from.right - text.right : from.left - text.left;
      const x = Math.min(Math.max(rawX, Math.min(0, to.left - text.left)), Math.max(0, to.right - text.right));
      const y = from.top + from.height / 2 - (to.top + to.height / 2);

      said.style.opacity = "0";
      hiddenSaid = said;
      flyingKey = key;

      if (Math.abs(shift) > 0.5) {
        if (shift < 0) inner.style.paddingBottom = `${8 - shift}px`;
        go(inner, [{ transform: `translateY(${shift}px)` }, {}], MOVE_MS, delay);
      }
      if (delay) holder.style.opacity = "0";
      const way = go(
        holder,
        [
          { opacity: 1, transform: `translate(${x}px,${y}px)` },
          { opacity: 1, transform: "none" },
        ],
        MOVE_MS,
        delay,
        MOVE_EASE,
        delay ? "forwards" : "backwards",
      );
      if (!way) return stop();
      const land = () => flyingKey && stop(true);
      way.onfinish = land;
      timer = setTimeout(() => way.playState !== "paused" && way.playbackRate >= 1 && land(), delay + MOVE_MS + 16);
    },
    rise(row: HTMLElement) {
      const bubble = row.querySelector<HTMLElement>(".bubble");
      if (!bubble) return;
      const choices = bubble.querySelector<HTMLElement>(".choices:not([hidden])");
      for (const part of [
        row.querySelector(".person"),
        ...(choices ? [...bubble.children].filter((c) => c !== choices && !(c as HTMLElement).hidden) : [bubble]),
      ]) {
        if (part) runAnimation(part, RISE, 260);
      }
      if (choices)
        all(choices, ".choice, h3, tr, .zone").forEach((piece, i) => runAnimation(piece, RISE, 260, (i + 1) * 40));
    },
    open(from: DOMRect | undefined, isPhone: boolean, isLeft: boolean, faders: HTMLElement[], sliders: HTMLElement[]) {
      stop();
      if (from?.width && from.height) {
        const p = box(panel);
        const inset = [from.top - p.top, p.right - from.right, p.bottom - from.bottom, from.left - p.left]
          .map((n) => `${Math.max(0, n)}px`)
          .join(" ");
        const r = isPhone ? "0" : isLeft ? "0 28px 0 0" : "28px 0 0 0";
        if (!isPhone && p.width && p.height) {
          shade = h("div", { className: "panel-shadow", attrs: { "aria-hidden": "true" } });
          panel.before(shade);
          const shadow = go(
            shade,
            [
              {
                opacity: 0.4,
                transform: `translate(${from.left - p.left}px,${from.top - p.top}px) scale(${from.width / p.width},${from.height / p.height})`,
              },
              {},
            ],
            420,
          );
          if (shadow) shadow.onfinish = clearShade;
          else clearShade();
        }
        go(
          panel,
          [
            { clipPath: `inset(${inset} round ${r})`, backgroundColor: "var(--solid)" },
            { clipPath: `inset(0 round ${r})`, backgroundColor: "var(--ground)" },
          ],
          420,
        );
        for (const part of faders) if (!part.hidden) go(part, [{ opacity: 0 }, {}], 260, 140);
        const dx = isLeft ? -28 : 28;
        sliders.forEach((part, i) =>
          go(part, [{ opacity: 0, transform: `translateX(${dx}px)` }, {}], 380, 80 + i * 30),
        );
      } else {
        go(panel, [{ opacity: 0 }, {}], 200, 0, "ease-out");
      }
    },
    stop,
  };
};
