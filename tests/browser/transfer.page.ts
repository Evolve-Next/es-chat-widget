/** What transfer.spec.ts runs in the page: the real transfer, download and cancellation, without the engine. */
import { filesApi } from "../../src/webchat/contract/files-api";
import { browserPorts } from "../../src/webchat/conversation/browser";
import { browserMediaPorts } from "../../src/webchat/media/browser";

// Another origin than the page, as for a customer: the browser asks for permission first
const options = { apiBase: `http://localhost:${location.port}`, widgetKey: "wc_7kP9mX2q" };
const ports = browserMediaPorts(browserPorts(options));
const api = filesApi({ ...options, fetch: ports.fetch, clock: ports.clock });
const SECRET = "s".repeat(43);

const decode = async (content: Blob) => {
  const image = new Image();
  image.src = ports.urls.create(content);
  return image.decode().then(
    () => image.naturalWidth,
    (error: unknown) => String(error),
  );
};

export const transfer = async () => {
  const progress: number[] = [];
  const file = new File([new Uint8Array(3_000_000)], "brief.PDF", { type: "application/x-pdf" });
  const status = await ports.put({
    url: `${options.apiBase}/storage`,
    headers: { "Content-Type": "application/pdf" },
    body: file,
    onProgress: (sent) => progress.push(sent),
    signal: new AbortController().signal,
  });
  const answer = await api.file(SECRET, "media_1", new AbortController().signal);
  if (!answer.ok) return { status, sent: progress.at(-1), code: answer.code };
  const { value } = answer;
  return {
    status,
    sent: progress.at(-1),
    size: value.size,
    type: value.type,
    width: await decode(value.slice(0, value.size, "image/png")),
    // The same bytes without any slice() of a response
    copied: await decode(new Blob([await value.arrayBuffer()], { type: "image/png" })),
  };
};

export const cancelOnLeave = () => void ports.page.onLeave(() => void api.cancel(SECRET, "upload_1", true));

declare global {
  interface Window {
    review: { transfer: typeof transfer; cancelOnLeave: typeof cancelOnLeave };
  }
}
window.review = { transfer, cancelOnLeave };
