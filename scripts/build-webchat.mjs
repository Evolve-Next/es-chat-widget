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
 * (`contract.test.ts` checks that).
 */
const UNUSED = {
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
const withoutUnusedParts = () => {
  const missing = new Set(Object.keys(UNUSED));
  return {
    name: "es-webchat:without-unused-parts",
    load(id) {
      const file = Object.keys(UNUSED).find((file) => id.endsWith(file));
      missing.delete(file);
      return file ? UNUSED[file] : null;
    },
    /** After an update of Socket.IO a file can have another name: then this list has to be checked again. */
    buildEnd(error) {
      if (!error && hasSocket(this) && missing.size) this.error(`Not found in Socket.IO: ${[...missing].join(", ")}`);
    },
  };
};
/** The loader has no socket. */
const hasSocket = (context) => [...context.getModuleIds()].some((id) => id.includes("/engine.io-client/"));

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
  minify: {
    compress: true,
    mangle: true,
    // Private names, ours and those of Socket.IO. Kept: one that it sends, and two that it writes as strings
    mangleProps: { include: /^_[a-zA-Z]/, reserved: ["_placeholder", "_destroy", "_reconnecting"] },
    codegen: true,
  },
});
const app = readFileSync(new URL(`../${outDir}/webchat/v1/app.js`, import.meta.url));

// The loader asks for app.js?v=<hash>, so a browser never pairs a new loader with an app.js cached before it
const appVersion = createHash("sha256").update(app).digest("hex").slice(0, 10);
await run("src/webchat/loader/index.ts", "chat.js", "iife", {
  define: { __WEBCHAT_APP_VERSION__: JSON.stringify(appVersion) },
});

console.log(`es-webchat v${version} (${mode}) → ${outDir}/webchat/v1/`);
