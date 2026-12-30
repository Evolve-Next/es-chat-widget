/** What media.spec.ts runs in the page: the engine and its files, and nothing on the screen. */
import { createConversation } from "../../src/webchat/conversation";
import { browserPorts } from "../../src/webchat/conversation/browser";
import type { Media } from "../../src/webchat/media";
import { createMedia } from "../../src/webchat/media";
import { browserMediaPorts } from "../../src/webchat/media/browser";

declare global {
  interface Window {
    media: Media;
    tracks: MediaStreamTrack[];
  }
}

const options = { apiBase: "https://api.easysocial.in", widgetKey: "wc_7kP9mX2q" };
const ports = browserPorts(options);
window.chat = createConversation({ ...options, ports });

window.media = createMedia({
  ...options,
  chat: window.chat,
  features: { uploads: true, voice: true, location: true },
  ports: browserMediaPorts(ports),
});

window.tracks = [];
const devices = navigator.mediaDevices as MediaDevices | undefined;
const getUserMedia = devices?.getUserMedia.bind(devices);
if (devices && getUserMedia) {
  devices.getUserMedia = async (constraints) => {
    const stream = await getUserMedia(constraints);
    window.tracks.push(...stream.getTracks());
    return stream;
  };
}
