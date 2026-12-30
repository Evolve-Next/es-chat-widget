export interface Sound {
  /** Call it when the Visitor does something: browsers allow sound only from then on. */
  allow(): void;
  play(): void;
  isMuted(): boolean;
  setMuted(muted: boolean): void;
}

/** Not a key of the conversation: it says nothing about one, and outlives a reset. */
const KEY = "es-webchat-muted";
/** Two soft notes, each in Hz. */
const NOTES = [660, 880];
const NOTE_S = 0.12;
const VOLUME = 0.05;

/** A short, quiet sound, made here so that nothing has to be loaded. */
export const createSound = (): Sound => {
  let context: AudioContext | null = null;
  /** For a browser that stores nothing. */
  let muted = false;

  /** Runs `use` with sound switched on, if the browser lets us. */
  const withContext = async (use: (context: AudioContext) => void) => {
    try {
      context ??= new AudioContext();
      await context.resume();
      use(context);
    } catch {
      // No sound then. The badge and the launcher's name say the same
    }
  };

  const sound: Sound = {
    allow() {
      if (!context) void withContext((ready) => void ready.suspend());
    },
    play() {
      if (sound.isMuted() || navigator.userActivation?.hasBeenActive === false) return;
      void withContext((ready) => {
        const volume = ready.createGain();
        volume.connect(ready.destination);
        const end = ready.currentTime + NOTES.length * NOTE_S + 0.2;
        volume.gain.setValueAtTime(VOLUME, ready.currentTime);
        volume.gain.exponentialRampToValueAtTime(0.0001, end);
        const tone = ready.createOscillator();
        NOTES.forEach((note, index) => tone.frequency.setValueAtTime(note, ready.currentTime + index * NOTE_S));
        tone.connect(volume);
        tone.addEventListener("ended", () => void ready.suspend());
        tone.start();
        tone.stop(end);
      });
    },
    isMuted() {
      try {
        return muted || localStorage.getItem(KEY) !== null;
      } catch {
        return muted;
      }
    },
    setMuted(next) {
      muted = next;
      try {
        if (next) localStorage.setItem(KEY, "1");
        else localStorage.removeItem(KEY);
        // From here on storage knows, also when another tab changes it
        muted = false;
      } catch {
        // Kept for this page only
      }
    },
  };
  return sound;
};
