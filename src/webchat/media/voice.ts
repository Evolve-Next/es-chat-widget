import { LIMITS } from "../contract/limits";
import { Scope } from "../conversation/scope";
import { plainType } from "./formats";
import { Observable } from "./observable";
import type { MediaPorts, Microphone } from "./ports";
import type { Session } from "./session";

/** Why there is no recording. `voiceProblem` has the text. */
export type VoiceRefusal = "denied" | "no-microphone" | "unsupported" | "disabled" | "failed";

export type VoiceState =
  | { phase: "idle" }
  /** The browser asks the Visitor for permission. */
  | { phase: "asking" }
  /** Milliseconds since 1970. It stops by itself at `endsAt`. */
  | { phase: "recording"; startedAt: number; endsAt: number }
  /** `url` is a `blob:` address to listen to it, good until it is sent or discarded. */
  | { phase: "preview"; url: string; durationMs: number; stoppedBy: "visitor" | "limit" | "microphone" }
  | { phase: "refused"; reason: VoiceRefusal };

export interface Voice {
  getState(): VoiceState;
  subscribe(listener: (state: VoiceState) => void): () => void;
  /** Asks for the microphone and records. Only from `idle` and `refused`. */
  start(): void;
  /** Ends the recording: the preview follows a moment later. */
  stop(): void;
  /** Back to `idle`, from everywhere. */
  discard(): void;
  /** Hands the preview to the uploads. @returns its key there, or null when it cannot go now: the preview stays */
  send(): string | null;
}

/** In order of preference. The API converts what another browser cannot play. */
const RECORDED = [
  { type: "audio/webm;codecs=opus", ending: "webm" },
  { type: "audio/mp4", ending: "m4a" },
  { type: "audio/ogg;codecs=opus", ending: "ogg" },
  { type: "audio/webm", ending: "webm" },
];

/** A recorder that has not finished by then never will. */
const FINISH_MS = 2000;

const REASONS: Record<string, VoiceRefusal> = {
  NotAllowedError: "denied",
  SecurityError: "denied",
  NotFoundError: "no-microphone",
  OverconstrainedError: "no-microphone",
};

const IDLE: VoiceState = { phase: "idle" };

export const createVoice = (options: {
  /** The conversation of this moment, if the Visitor can record in it. */
  allowed: () => Session | null;
  upload: (file: File) => string | null;
  ports: MediaPorts;
}): Voice & { refresh(): void; settle(): void } => {
  const { ports } = options;
  const { clock, urls } = ports;
  const state = new Observable<VoiceState>(IDLE);
  /** From the start to the preview. Closing it gives the microphone back. */
  let work: Scope | null = null;
  let stop: (() => void) | null = null;
  let recorded: File | null = null;
  /** The conversation that it was made in. */
  let session: Session | null = null;
  let leaveSession = () => {};

  /** Ends whatever there is, and goes to `next`. */
  const end = (next: VoiceState) => {
    leaveSession();
    leaveSession = () => {};
    work?.close();
    work = stop = recorded = session = null;
    const { phase } = state.getState();
    const { url } = { url: "", ...state.getState() };
    if (phase === "preview") urls.revoke(url);
    if (phase !== next.phase || next !== IDLE) state.set(next);
  };
  const refuse = (reason: VoiceRefusal) => end({ phase: "refused", reason });

  const record = (microphone: Microphone, format: (typeof RECORDED)[number], scope: Scope) => {
    const pieces: Blob[] = [];
    let bytes = 0;
    let largest = 0;
    let stoppedBy: "visitor" | "limit" | "microphone" = "microphone";
    let stoppedAt = 0;
    const startedAt = clock.now();
    const endsAt = startedAt + LIMITS.voiceNoteSeconds * 1000;

    const finish = () => {
      if (!scope.active) return;
      if (!bytes) return refuse("failed");
      const type = plainType(format.type);
      const durationMs = Math.min(stoppedAt || clock.now(), endsAt) - startedAt;
      work = stop = null;
      scope.close();
      recorded = new File(pieces, `voice-note.${format.ending}`, { type });
      state.set({ phase: "preview", url: urls.create(recorded), durationMs, stoppedBy });
    };
    const recorder = microphone.record(format.type, {
      data(piece) {
        if (!scope.active) return;
        pieces.push(piece);
        bytes += piece.size;
        largest = Math.max(largest, piece.size);
        // Room for the piece that is being recorded, and for one more until the recorder has stopped
        // The clock too: a browser holds the timers of a hidden page back, but not the recorder
        if (bytes + 2 * largest > LIMITS.fileBytes || clock.now() >= endsAt) stopFor("limit");
      },
      stopped: finish,
      // What was recorded until then is still there
      failed: finish,
    });
    const stopFor = (reason: "visitor" | "limit") => {
      if (stoppedAt) return;
      stoppedBy = reason;
      stoppedAt = clock.now();
      scope.after(FINISH_MS, finish);
      recorder.stop();
    };
    stop = () => stopFor("visitor");
    scope.onClose(() => {
      if (stoppedAt) return;
      stoppedAt = clock.now();
      recorder.stop();
    });
    scope.after(endsAt - startedAt, () => stopFor("limit"));
    state.set({ phase: "recording", startedAt, endsAt });
  };

  const start = async () => {
    const { phase } = state.getState();
    if (phase !== "idle" && phase !== "refused") return;
    const allowed = options.allowed();
    if (!allowed) return refuse("disabled");
    const format = RECORDED.find(({ type }) => ports.voice.supports(type));
    if (!format) return refuse("unsupported");

    const scope = new Scope(clock, () => allowed.scope.holds());
    session = allowed;
    work = scope;
    leaveSession = allowed.scope.onClose(() => end(IDLE));
    state.set({ phase: "asking" });
    try {
      const microphone = await ports.voice.openMicrophone();
      // The Visitor may have given up before the answer
      if (!scope.holds()) return microphone.release();
      scope.onClose(() => microphone.release());
      record(microphone, format, scope);
    } catch (error) {
      if (scope.active) refuse(REASONS[(error as DOMException | null)?.name ?? ""] ?? "failed");
    }
  };

  return {
    getState: state.getState,
    subscribe: state.subscribe,
    start: () => void start(),
    stop: () => stop?.(),
    discard: () => end(IDLE),
    send() {
      // Another tab may have started a new conversation just now: this one was not recorded for it
      if (!session?.scope.holds()) return null;
      const key = recorded && options.upload(recorded);
      if (key) end(IDLE);
      return key;
    },
    /** Nobody looks at the chat any more: a recording ends and stays as a preview. */
    settle() {
      if (stop) stop();
      else if (state.getState().phase === "asking") end(IDLE);
    },
    /** Something changed in the chat: is recording still allowed? */
    refresh() {
      const { phase } = state.getState();
      if ((phase === "asking" || phase === "recording") && !options.allowed()) refuse("disabled");
    },
  };
};
