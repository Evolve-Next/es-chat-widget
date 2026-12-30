import { h } from "../../core/dom";
import { MIC_PATH, STOP_PATH } from "../icons";
import type { Voice, VoiceState } from "../media";
import { APP_TEXT } from "../strings";
import { createPlayer } from "./player";
import { button, glyph, timeText } from "./ui";

/** What takes the place of the message field while a voice note is made. */
export interface Recorder {
  element: HTMLElement;
  readonly isOpen: boolean;
  focus(): void;
  /** Stops the playback. */
  pause(): void;
  destroy(): void;
}

const TICK_MS = 250;

export const createRecorder = (options: {
  voice: Voice;
  /** It opened, closed, or shows something else. */
  onChange(): void;
  /** The recording went down with its chat. */
  onLost(): void;
  /** The recording cannot be sent now. */
  onStuck(): void;
  say(text: string): void;
}): Recorder => {
  const { voice, say } = options;
  const element = h("div", {
    className: "recorder sheet",
    attrs: { role: "group", "aria-label": APP_TEXT.voice, lang: "en" },
  });
  let ticking: ReturnType<typeof setInterval> | undefined;
  let stopPlaying = () => {};
  let first: HTMLElement | null = null;

  /** The Visitor discards or sends it just now. Everything else that ends it is a loss. */
  let isDecided = false;
  const decide = <T>(run: () => T): T => {
    isDecided = true;
    const result = run();
    isDecided = false;
    return result;
  };
  const discard = () => button("button", APP_TEXT.discard, () => decide(voice.discard));
  const actions = (...buttons: HTMLElement[]) => h("div", { className: "actions" }, buttons);

  const build = (state: VoiceState): HTMLElement[] => {
    if (state.phase === "asking") {
      first = button("button", APP_TEXT.cancel, () => voice.discard());
      return [
        h("p", { className: "sheet-line" }, [glyph(MIC_PATH), h("span", { text: APP_TEXT.askingMicrophone })]),
        actions(first),
      ];
    }
    if (state.phase === "recording") {
      const time = h("span", { className: "time" });
      const tick = () => {
        const seconds = (Date.now() - state.startedAt) / 1000;
        time.textContent = `${timeText(seconds)} / ${timeText((state.endsAt - state.startedAt) / 1000)}`;
      };
      tick();
      ticking = setInterval(tick, TICK_MS);
      first = button("button primary", APP_TEXT.stop, () => voice.stop());
      first.prepend(glyph(STOP_PATH));
      return [
        h("p", { className: "sheet-line" }, [
          h("span", { className: "recording-dot" }),
          h("span", { text: APP_TEXT.recording }),
          time,
        ]),
        actions(discard(), first),
      ];
    }
    if (state.phase !== "preview") return [];
    const player = createPlayer({
      name: APP_TEXT.voice,
      durationSeconds: state.durationMs / 1000,
      onUnplayable: () => {},
    });
    player.load(state.url);
    stopPlaying = player.stop;
    // Not "Send": Enter held down on "Stop" would press it too
    first = player.button;
    const why = state.stoppedBy === "visitor" ? "" : APP_TEXT.stoppedBy[state.stoppedBy];
    const send = button("button primary", APP_TEXT.sendVoice, () => {
      if (decide(voice.send) === null) options.onStuck();
      else say(APP_TEXT.sendingFiles(1));
    });
    return [
      ...(why ? [h("p", { className: "sheet-line", text: why })] : []),
      h("div", { className: "file sound" }, [player.element]),
      actions(discard(), send),
    ];
  };

  let phase: VoiceState["phase"] | null = null;
  const draw = (state: VoiceState) => {
    if (state.phase === phase) return;
    const wasRecording = phase === "recording";
    const isLost = state.phase === "idle" && (wasRecording || phase === "preview") && !isDecided;
    phase = state.phase;
    clearInterval(ticking);
    stopPlaying();
    stopPlaying = () => {};
    first = null;
    element.replaceChildren(...build(state));
    options.onChange();
    if (phase === "recording") say(APP_TEXT.recording);
    if (state.phase === "preview") {
      say(
        `${APP_TEXT.recorded(timeText(state.durationMs / 1000))} ${
          state.stoppedBy === "visitor" ? "" : APP_TEXT.stoppedBy[state.stoppedBy]
        }`,
      );
    } else if (isLost) options.onLost();
    else if (wasRecording && phase === "idle") say(APP_TEXT.discarded);
  };
  const stop = voice.subscribe(draw);

  return {
    element,
    get isOpen() {
      const now = voice.getState().phase;
      return now === "asking" || now === "recording" || now === "preview";
    },
    focus: () => first?.focus(),
    pause: () => stopPlaying(),
    destroy() {
      stop();
      clearInterval(ticking);
      stopPlaying();
    },
  };
};
