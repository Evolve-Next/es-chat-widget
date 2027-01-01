// Builds the two Web chat files, with no source maps, into <out-dir>/webchat/v1/:
//   chat.js — the loader: a self-running classic script, what businesses embed
//   app.js  — the chat itself: an ES module that the loader imports when a Visitor opens the chat
// Usage: node scripts/build-webchat.mjs [--mode production|staging] [--out-dir <dir>]
import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: { mode: { type: "string", default: "production" }, "out-dir": { type: "string" } },
});
const mode = values.mode;
const outDir = values["out-dir"] ?? (mode === "production" ? "dist-webchat" : `dist-webchat-${mode}`);
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

rmSync(new URL(`../${outDir}`, import.meta.url), { recursive: true, force: true });

/**
 * Parts of Socket.IO that Web chat never uses. Its third transport, WebTransport, is not switched on in
 * `live-socket.ts`. Binary data does not exist in the contract: every frame is JSON, and files go over HTTP
 * (`contract.test.ts` checks that). Its long-polling uses `fetch` instead of XMLHttpRequest: like its own transport for
 * `fetch`, and closing also ends the request that waits for the next message. The browser's `URL` and `URLSearchParams`
 * replace its parsers for old browsers. `tests/browser` runs the built app.js against a real Socket.IO server.
 */
const UNUSED = {
  "/engine.io-client/build/esm/contrib/parseqs.js":
    "export const encode = (query) => String(new URLSearchParams(query)); export const decode = undefined;",
  "/engine.io-client/build/esm/transports/polling-xhr.js": `import { Polling } from "./polling.js";
    export class XHR extends Polling {
      constructor(options) {
        super(options);
        this._stop = new AbortController();
      }
      doPoll() {
        this._ask({ signal: this._stop.signal }, (data) => this.onData(data));
      }
      doWrite(body, done) {
        this._ask({ method: "POST", body }, done);
      }
      doClose() {
        super.doClose();
        this._stop.abort();
      }
      _ask(options, done) {
        fetch(this.uri(), { ...options, referrerPolicy: "strict-origin" })
          .then((answer) => (answer.ok ? answer.text() : Promise.reject(answer.status)))
          .then(done)
          // Also when the first packet cannot be read: it would throw on the page of the business, and nothing would connect
          .catch((reason) => this._stop.signal.aborted || this.onError("fetch error", reason));
      }
    }`,
  "/engine.io-client/build/esm/contrib/parseuri.js": `export const parse = (text) => {
      const { protocol, hostname, port, pathname, search } = new URL(text);
      return { protocol: protocol.slice(0, -1), host: hostname.replace(/^\\[|]$/g, ""), port, path: pathname, query: search.slice(1) };
    };`,
  "/socket.io-client/build/esm/url.js": `import { parse } from "engine.io-client";
    export const url = (uri, path) => {
      const parts = parse(uri);
      const href = new URL(uri).origin;
      return { ...parts, source: uri, id: href + path, href };
    };`,
  "/engine.io-client/build/esm/transports/webtransport.js": "export const WT = undefined;",
  "/engine.io-parser/build/esm/encodePacket.browser.js": `import { PACKET_TYPES } from "./commons.js";
    export const encodePacket = ({ type, data }, supportsBinary, callback) => callback(PACKET_TYPES[type] + (data || ""));
    export const encodePacketToBinary = undefined;`,
  "/engine.io-parser/build/esm/decodePacket.browser.js": `import { ERROR_PACKET, PACKET_TYPES_REVERSE } from "./commons.js";
    export const decodePacket = (packet) => {
      const type = typeof packet === "string" && PACKET_TYPES_REVERSE[packet[0]];
      return type ? { type, ...(packet.length > 1 && { data: packet.slice(1) }) } : ERROR_PACKET;
    };`,
  "/socket.io-parser/build/esm/is-binary.js":
    "export const isBinary = () => false; export const hasBinary = () => false;",
  "/socket.io-parser/build/esm/binary.js":
    "export const deconstructPacket = undefined; export const reconstructPacket = (packet) => packet;",
};
/** The versions that `UNUSED` was written for. With another one, compare each replaced file with the new original. */
const WRITTEN_FOR = {
  "engine.io-client": "6.6.9",
  "engine.io-parser": "5.2.3",
  "socket.io-client": "4.8.4",
  "socket.io-parser": "4.2.8",
};
const withoutUnusedParts = () => {
  const missing = new Set(Object.keys(UNUSED));
  return {
    name: "es-webchat:without-unused-parts",
    load(id) {
      const file = Object.keys(UNUSED).find((file) => id.endsWith(file));
      if (!file) return null;
      missing.delete(file);
      const name = file.split("/")[1];
      const { version } = JSON.parse(readFileSync(`${id.slice(0, -file.length)}/${name}/package.json`, "utf8"));
      if (version !== WRITTEN_FOR[name])
        this.error(`${name} is ${version}, and not ${WRITTEN_FOR[name]}: see WRITTEN_FOR`);
      return UNUSED[file];
    },
    buildEnd(error) {
      if (!error && hasSocket(this) && missing.size) this.error(`Not found in Socket.IO: ${[...missing].join(", ")}`);
    },
  };
};
/** The loader has no socket. */
const hasSocket = (context) => [...context.getModuleIds()].some((id) => id.includes("/engine.io-client/"));

/**
 * Long names of our own properties that become short ones in app.js. Only names that stay inside it: never one that is
 * stored, sent, handed to the loader or written as a string, because each build shortens them in its own way. The build
 * fails if one of them is also a name in `KEPT`, in chat.js, or left in app.js because it is written as a string there.
 */
const OWN_NAMES = `
  addPictures brandName businessBubbleColor businessName businessTyping canChoose checkAvailability
  confirmNewChat declineNewChat fileFailed fileUnavailable focusHome getState hasNewsBelow isAllowed
  isAvailable isConfirmed isHandedOver isInSight isLoadingOlder isMemoryOnly isMuted isOnline isOpen isReady
  isResetIncomplete isVerifying limitedUntil loadOlder markViewed menuButton menuItems onChange onClosed
  onLost onSent onStuck onToggle privacyUrl resetCount setMuted stoppedBy toNews unavailableMessage visitorBubbleColor
  welcomeMessage whatsappUrl
`
  .trim()
  .split(/\s+/);
/** The same for chat.js. */
const LOADER_NAMES =
  "appUrl background closed isClosed loadApp loadFailed onWhite primaryColor retryAfterMs retryable unread".split(" ");
const shorten = (names, reserved = []) => ({
  compress: true,
  mangle: true,
  mangleProps: { include: new RegExp(`^(${names.join("|")})$`), reserved },
  codegen: true,
});
/** Where names stand that others know: the contract, what app.js sends and stores, and what the loader and app.js share. */
const KEPT = [
  "contract/webchat/v1/openapi.json",
  "contract/webchat/v1/schemas.json",
  "src/webchat/contract/features.ts",
  "src/webchat/contract/files-api.ts",
  "src/webchat/contract/live-socket.ts",
  "src/webchat/contract/visitor-api.ts",
  "src/webchat/contract/visitor.ts",
  "src/webchat/contract/wire-settings.ts",
  "src/webchat/conversation/store.ts",
  "src/webchat/app-interface.ts",
];
const failOnOwnName = (file) => {
  const found = readFileSync(`${root}/${file}`, "utf8").match(new RegExp(`\\b(${OWN_NAMES.join("|")})\\b`));
  if (found) throw new Error(`${file} has the name "${found[0]}": take it out of OWN_NAMES`);
};
KEPT.forEach(failOnOwnName);

/** The licences of the packages in app.js. The file has to name each of them. */
const NOTICES = "https://github.com/Evolve-Next/es-chat-widget/blob/master/THIRD-PARTY-NOTICES.md";
const run = (entry, fileName, format, { define = {}, target, minify = true } = {}) =>
  build({
    root,
    mode,
    configFile: `${root}/vite.config.ts`,
    logLevel: "warn",
    publicDir: false,
    define,
    plugins: [withoutUnusedParts()],
    build: {
      outDir: `${outDir}/webchat/v1`,
      emptyOutDir: false,
      sourcemap: false,
      minify: true,
      ...(target && { target }),
      // Native logical properties: for older targets they are turned into left and right, which breaks right-to-left
      cssTarget: ["chrome89", "firefox89", "safari15"],
      copyPublicDir: false,
      reportCompressedSize: false,
      lib: { entry: `${root}/${entry}`, name: "ESWebChatLoader", formats: [format], fileName: () => fileName },
      rolldownOptions: {
        // Vite leaves whitespace and comments in ES libraries unless the bundler itself is told to minify
        output: {
          minify,
          comments: false,
          postBanner: `/*! es-webchat v${version} (${mode}) | EasySocial Web chat${format === "es" ? ` | Licences: ${NOTICES}` : ""} */`,
        },
      },
    },
  });

// Nothing is rewritten for browsers that could not show its styles anyway. A list would only add to the target of
// vite.config.ts, and not replace it
await run("src/webchat/app/index.ts", "app.js", "es", {
  target: "es2020",
  // Private names, ours and those of Socket.IO, and `OWN_NAMES`. Kept: one that it sends, and two that it writes as strings
  minify: shorten(["_[a-zA-Z].*", ...OWN_NAMES], ["_placeholder", "_destroy", "_reconnecting"]),
});
const app = readFileSync(new URL(`../${outDir}/webchat/v1/app.js`, import.meta.url));

// The loader asks for app.js?v=<hash>, so a browser never pairs a new loader with an app.js cached before it
const appVersion = createHash("sha256").update(app).digest("hex").slice(0, 10);
await run("src/webchat/loader/index.ts", "chat.js", "iife", {
  define: { __WEBCHAT_APP_VERSION__: JSON.stringify(appVersion) },
  // As app.js: a browser that cannot read this could not open the chat either, and shows no button
  target: "es2020",
  minify: shorten(LOADER_NAMES),
});

for (const file of ["app.js", "chat.js"]) failOnOwnName(`${outDir}/webchat/v1/${file}`);

console.log(`es-webchat v${version} (${mode}) → ${outDir}/webchat/v1/`);
