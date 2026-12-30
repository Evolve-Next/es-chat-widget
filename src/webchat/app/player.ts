import { h } from "../../core/dom";
import { PAUSE_PATH, PLAY_PATH } from "../icons";
import { APP_TEXT } from "../strings";
import { iconButton, relabel, timeText } from "./ui";

export interface Player {
  element: HTMLElement;
  /** The button that plays. */
  button: HTMLElement;
  /** The sound is here. It starts if the Visitor asked for it. */
  load(url: string): void;
  /** It will not come. */
  reset(): void;
  /** Pauses it, and forgets that somebody wanted to hear it. */
  stop(): void;
}

/** Two sounds at once would be noise. */
let playing: HTMLAudioElement | null = null;

/** Plays a sound: play and pause, a slider for the position, and the time. The same in every browser. */
export const createPlayer = (options: {
  /** What it plays, such as "Voice message". */
  name: string;
  durationSeconds: number | null;
  /** The Visitor wants to hear it, and it is not here yet. */
  onWanted?: () => void;
  /** The browser cannot play it. */
  onUnplayable: () => void;
}): Player => {
  const audio = new Audio();
  let isWanted = false;
  /** Where the Visitor put the slider before the sound was here. */
  let startAt = 0;

  const isLoaded = () => audio.src !== "";
  // A recording that the browser made itself has no length in it, and reads as endless
  const total = () => (Number.isFinite(audio.duration) ? audio.duration : (options.durationSeconds ?? 0));
  // After its end it starts over. Not every browser can go back there in a recording of its own
  const position = () => (audio.ended ? 0 : isLoaded() ? audio.currentTime : startAt);

  const button = iconButton("icon-button play", `${APP_TEXT.play}: ${options.name}`, PLAY_PATH, () => {
    if (!isLoaded()) {
      isWanted = !isWanted;
      if (isWanted) options.onWanted?.();
    } else if (audio.paused) play();
    else audio.pause();
    draw();
  });
  const slider = h("input", {
    className: "seek",
    attrs: { type: "range", min: "0", step: "0.1", "aria-label": `${APP_TEXT.position}: ${options.name}` },
  });
  const time = h("span", { className: "time" });

  const draw = () => {
    const isActive = isLoaded() ? !audio.paused : isWanted;
    relabel(button, `${isActive ? APP_TEXT.pause : APP_TEXT.play}: ${options.name}`, isActive ? PAUSE_PATH : PLAY_PATH);
    button.classList.toggle("busy", isWanted && !isLoaded());
    const length = total();
    const now = Math.min(position(), length || Infinity);
    // Until the length is known, the slider goes on slowly
    slider.max = String(length || now + 60);
    slider.value = String(now);
    slider.setAttribute(
      "aria-valuetext",
      length ? APP_TEXT.positionOf(timeText(now), timeText(length)) : timeText(now),
    );
    const times = [...(isActive || now > 0 ? [now] : []), ...(length ? [length] : [])];
    time.textContent = times.map(timeText).join(" / ");
  };
  const play = () => {
    if (playing !== audio) playing?.pause();
    playing = audio;
    // Safari can refuse when loading took long after the tap. The button then still says "Play"
    audio.play().catch(() => draw());
  };

  slider.addEventListener("input", () => {
    if (isLoaded()) audio.currentTime = Number(slider.value);
    else startAt = Number(slider.value);
    draw();
  });
  for (const name of ["play", "pause", "timeupdate", "durationchange", "seeked", "ended"])
    audio.addEventListener(name, draw);
  audio.addEventListener("error", () => {
    // Once it knows the length it can play: Firefox also reports a missing loudspeaker, and goes on
    if (isLoaded() && !audio.readyState) options.onUnplayable();
  });
  draw();

  return {
    element: h("div", { className: "player" }, [button, slider, time]),
    button,
    load(url) {
      audio.src = url;
      if (startAt) audio.currentTime = startAt;
      if (isWanted) play();
      isWanted = false;
      draw();
    },
    reset() {
      isWanted = false;
      draw();
    },
    stop() {
      isWanted = false;
      audio.pause();
      if (playing === audio) playing = null;
      draw();
    },
  };
};
