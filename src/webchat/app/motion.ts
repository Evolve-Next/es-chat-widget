import { h } from "../../core/dom";

/** Everything that changes its place together takes this duration and curve. */
export const MOVE_MS = 340;
export const MOVE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const CLOSE_EASE = "cubic-bezier(0.5, 0, 0.2, 1)";
const CLOSING = ".choice, h3, tr, .zone";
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
): Animation | null => {
  if (reduced() || typeof element.animate !== "function") return null;
  const anim = element.animate(frames, { duration, delay, easing, fill: "backwards" });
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

  const go = (el: Element, frames: Keyframe[], ms = MOVE_MS, delay = 0, easing = MOVE_EASE) => {
    const anim = runAnimation(el, frames, ms, delay, easing);
    if (anim) anims.push(anim);
    return anim;
  };

  const stop = (notify = false, allAnims = false) => {
    const wasFlying = flyingKey !== null;
    flyingKey = null;
    clearTimeout(timer);
    timer = undefined;
    for (const anim of anims.splice(0)) anim.cancel();
    inner.style.paddingBottom = "";
    flight.replaceChildren();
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

  const closeRows = (chosen: HTMLElement) => {
    const choices = chosen.closest<HTMLElement>(".choices");
    const target = chosen.closest<HTMLElement>(".choice, tr");
    if (!choices || !target) return;
    const v = box(view);
    const c = box(choices);
    const top = Math.max(c.top, v.top);
    const bottom = Math.min(c.bottom, v.bottom);
    if (bottom <= top) return;

    const rows = all(choices);
    const targetTop = box(target).top;
    const ways = rows.map((r) => targetTop - box(r).top);
    const hit = rows.indexOf(chosen);
    const copy = choices.cloneNode(true) as HTMLElement;
    all(copy, "[id]").forEach((n) => n.removeAttribute("id"));
    copy.style.marginTop = `${c.top - top}px`;
    const layer = h("div", { className: "closing" }, [copy]);
    lay(layer, c.left, top, c.width, bottom - top);

    const copies = all(copy);
    const hidden = hit >= 0 ? copies[hit] : all(copy, ".day")[all(choices, ".day").indexOf(chosen)];
    if (hidden) hidden.style.visibility = "hidden";

    let last: Animation | null = null;
    copies.forEach((row, i) => {
      if (i !== hit) {
        row.style.opacity = "0";
        last =
          go(row, [{ opacity: 1 }, { opacity: 0, transform: `translateY(${ways[i]}px)` }], 240, 0, CLOSE_EASE) ?? last;
      }
    });
    if (last) (last as Animation).onfinish = () => layer.remove();
    else layer.remove();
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
      if (reduced()) return;
      const rect = box(source);
      if (!rect.width && !rect.height) return;
      cameFrom = rect;
      if (close) closeRows(source);
    },
    fly(row: HTMLElement, key: string, shift: number) {
      const from = cameFrom;
      cameFrom = null;
      const said = row.querySelector<HTMLElement>(".bubble");
      if (!said || !from || reduced()) return;
      const to = box(said);
      if (!to.width && !to.height) return;

      const holder = said.cloneNode(true) as HTMLElement;
      holder.className = `bubble fly${row.classList.contains("long") ? " long" : ""}`;
      lay(holder, to.left, to.top, to.width, to.height);

      const range = document.createRange();
      range.selectNodeContents(holder);
      const content = range.getBoundingClientRect();
      const text = content.width > 0 ? content : to;
      const rawX = getComputedStyle(said).direction === "rtl" ? from.right - text.right : from.left - text.left;
      const x = Math.min(Math.max(rawX, Math.min(0, to.left - text.left)), Math.max(0, to.right - text.right));
      const y = from.top + from.height / 2 - (to.top + to.height / 2);

      said.style.opacity = "0";
      hiddenSaid = said;
      flyingKey = key;

      if (Math.abs(shift) > 0.5) {
        if (shift < 0) inner.style.paddingBottom = `${8 - shift}px`;
        go(inner, [{ transform: `translateY(${shift}px)` }, {}]);
      }
      const way = go(holder, [{ transform: `translate(${x}px, ${y}px)` }, {}]);
      if (!way) return stop();
      const land = () => flyingKey && stop(true);
      way.onfinish = land;
      timer = setTimeout(() => way.playState !== "paused" && way.playbackRate >= 1 && land(), MOVE_MS + 16);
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
      if (choices) all(choices).forEach((piece, i) => runAnimation(piece, RISE, 260, (i + 1) * 40));
    },
    open(from: DOMRect | undefined, isPhone: boolean, isLeft: boolean, faders: HTMLElement[], sliders: HTMLElement[]) {
      stop();
      if (from?.width && from.height) {
        const p = box(panel);
        const inset = [from.top - p.top, p.right - from.right, p.bottom - from.bottom, from.left - p.left]
          .map((n) => `${Math.max(0, n)}px`)
          .join(" ");
        const r = isPhone ? "0" : isLeft ? "0 28px 0 0" : "28px 0 0 0";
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
