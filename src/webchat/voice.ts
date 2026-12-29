import { MAX_FILE_BYTES } from "./uploads";

/** Explicitly requested microphone capture only. All bytes stay in memory until the user sends. */
export class VoiceRecorder {
  private stream?: MediaStream;
  private recorder?: MediaRecorder;
  private timer?: number;
  private chunks: Blob[] = [];
  private cancelled = false;
  constructor(
    private readonly win: Window,
    private readonly done: (file: File) => void,
    private readonly failed: (message: string) => void,
  ) {}
  async start() {
    if (!this.win.navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      this.failed("Voice recording is unavailable in this browser.");
      return;
    }
    this.cancelled = false;
    try {
      const stream = await this.win.navigator.mediaDevices.getUserMedia({ audio: true });
      if (this.cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find((t) =>
        MediaRecorder.isTypeSupported(t),
      );
      if (!mime) throw new Error("Unsupported recording");
      this.recorder = new MediaRecorder(stream, { mimeType: mime });
      this.chunks = [];
      this.recorder.ondataavailable = (e) => {
        if (e.data.size) this.chunks.push(e.data);
        if (this.chunks.reduce((n, b) => n + b.size, 0) >= MAX_FILE_BYTES) this.stop();
      };
      this.recorder.onerror = () => {
        this.failed("Voice recording stopped unexpectedly.");
        this.discard();
      };
      this.recorder.onstop = () => {
        this.release();
        if (this.cancelled) return;
        const blob = new Blob(this.chunks, { type: mime.split(";")[0] });
        this.chunks = [];
        if (!blob.size || blob.size > MAX_FILE_BYTES) {
          this.failed("Voice note exceeds the 16 MB limit or is empty.");
          return;
        }
        const extension = mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "webm";
        this.done(new File([blob], "voice-note." + extension, { type: blob.type }));
      };
      this.recorder.start(1000);
      this.timer = this.win.setTimeout(() => this.stop(), 5 * 60 * 1000);
    } catch {
      this.release();
      this.failed("Microphone access was denied or recording is unavailable. You can still send text.");
    }
  }
  stop() {
    if (this.recorder?.state === "recording") this.recorder.stop();
  }
  discard() {
    this.cancelled = true;
    this.stop();
    this.release();
  }
  private release() {
    if (this.timer !== undefined) this.win.clearTimeout(this.timer);
    this.timer = undefined;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
  }
}
