import { cpSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: { mode: { type: "string", default: "production" }, assemble: { type: "boolean", default: false } },
});
const outDir = "dist-webchat/webchat/v1";
rmSync(new URL("../dist-webchat", import.meta.url), { recursive: true, force: true });
for (const entry of [
  { src: "index.ts", name: "chat.js", format: "iife" },
  { src: "panel.ts", name: "chat-app.js", format: "es" },
]) {
  await build({
    root,
    mode: values.mode,
    configFile: root + "/vite.config.ts",
    logLevel: "warn",
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: false,
      copyPublicDir: false,
      reportCompressedSize: false,
      lib: {
        entry: root + "/src/webchat/" + entry.src,
        name: "EasySocialWebchat",
        formats: [entry.format],
        fileName: () => entry.name,
      },
    },
  });
}
if (values.assemble) {
  // Legacy contract tests always run against the original dist/ before this combination.
  const release = new URL("../dist-release", import.meta.url);
  rmSync(release, { recursive: true, force: true });
  cpSync(new URL("../dist", import.meta.url), release, { recursive: true });
  mkdirSync(new URL("../dist-release/webchat", import.meta.url), { recursive: true });
  cpSync(new URL("../dist-webchat/webchat", import.meta.url), new URL("../dist-release/webchat", import.meta.url), {
    recursive: true,
  });
}
