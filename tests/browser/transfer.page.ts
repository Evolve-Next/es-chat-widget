/** Review of W3: the real transfer and download code, without the engine. */
import { filesApi } from "../../src/webchat/contract/files-api";
import { browserPorts } from "../../src/webchat/conversation/browser";
import { browserMediaPorts } from "../../src/webchat/media/browser";

const options = { apiBase: location.origin, widgetKey: "wc_7kP9mX2q" };
const ports = browserMediaPorts(browserPorts(options));
const api = filesApi({ ...options, fetch: ports.fetch, clock: ports.clock });
const decode = async (content: Blob) => {
  const image = new Image();
  image.src = ports.urls.create(content);
  return image.decode().then(
    () => image.naturalWidth,
    (error: unknown) => String(error),
  );
};

Object.assign(window, {
  async review() {
    const progress: number[] = [];
    const file = new File([new Uint8Array(3_000_000)], "brief.PDF", { type: "application/x-pdf" });
    const status = await ports.put({
      url: `${location.origin}/storage`,
      headers: { "Content-Type": "application/pdf" },
      body: file,
      onProgress: (sent) => progress.push(sent),
      signal: new AbortController().signal,
    });
    const answer = await api.file("s".repeat(43), "media_1", new AbortController().signal);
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
  },
});
