import type { Ports } from "../conversation";
import type { BlobUrls, MediaPorts, PutFile, VoicePort } from "./ports";

/** With XMLHttpRequest, because fetch does not tell how much was sent. */
const putFile =
  (view: Window & typeof globalThis): PutFile =>
  ({ url, headers, body, onProgress, signal }) =>
    new Promise((resolve) => {
      const request = new view.XMLHttpRequest();
      const done = () => resolve(request.status);
      const none = () => resolve(0);
      try {
        request.open("PUT", url);
        for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
        request.upload.onprogress = ({ loaded }) => onProgress(loaded);
        request.onload = done;
        request.onerror = request.onabort = request.ontimeout = none;
        signal.addEventListener("abort", () => request.abort());
        if (signal.aborted) return none();
        // Without a type of its own: the browser would add a header for it that nobody signed
        request.send(body.slice());
      } catch {
        none();
      }
    });

const voicePort = (view: Window & typeof globalThis): VoicePort => {
  const { navigator } = view;
  return {
    // A page over http has no `mediaDevices`
    supports: (type) =>
      Boolean(navigator.mediaDevices?.getUserMedia) && view.MediaRecorder?.isTypeSupported?.(type) === true,
    async openMicrophone() {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      return {
        release: () => stream.getTracks().forEach((track) => track.stop()),
        record(type, events) {
          const recorder = new view.MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 64_000 });
          recorder.ondataavailable = ({ data }) => events.data(data);
          recorder.onstop = () => events.stopped();
          recorder.onerror = () => events.failed();
          recorder.start(1000);
          return {
            stop() {
              if (recorder.state !== "inactive") recorder.stop();
            },
          };
        },
      };
    },
  };
};

const blobUrls = (view: Window & typeof globalThis): BlobUrls => ({
  create: (content) => view.URL.createObjectURL(content),
  revoke: (url) => view.URL.revokeObjectURL(url),
});

/** What files and voice notes need, from a real browser. `ports` are those of the conversation. */
export const browserMediaPorts = (
  ports: Pick<Ports, "clock" | "random" | "randomBytes" | "fetch" | "page">,
  view: Window & typeof globalThis = window,
): MediaPorts => ({
  clock: ports.clock,
  random: ports.random,
  randomBytes: ports.randomBytes,
  fetch: ports.fetch,
  page: ports.page,
  put: putFile(view),
  voice: voicePort(view),
  urls: blobUrls(view),
});
