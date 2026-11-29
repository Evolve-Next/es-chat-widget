// Builds the four public CDN files into dist/, with no source maps:
//   es.chat.js / es.chat.min.js   — self-running IIFE from src/index.ts
//   es.chat.css / es.chat.min.css — compiled from src/styles/es.chat.scss
// Production builds also write the npm package payload to lib/ (ESM + types + styles + CDN copies).
// Usage: node scripts/build.mjs [--mode production|staging] [--out-dir <dir>]
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: { mode: { type: "string", default: "production" }, "out-dir": { type: "string" } },
});
const mode = values.mode;
const outDir = values["out-dir"] ?? (mode === "production" ? "dist" : `dist-${mode}`);
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const banner = `/*! es-chat v${version} (${mode}) | EasySocial website chat widget */`;

rmSync(new URL(`../${outDir}`, import.meta.url), { recursive: true, force: true });

/** One Vite build of the widget script or stylesheet. */
const run = (kind, minify) => {
  const suffix = minify ? ".min" : "";
  const isScript = kind === "script";
  return build({
    root,
    mode,
    configFile: `${root}/vite.config.ts`,
    logLevel: "warn",
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: isScript ? minify : false,
      cssMinify: minify,
      copyPublicDir: false,
      reportCompressedSize: false,
      ...(isScript
        ? {
            lib: {
              entry: `${root}/src/index.ts`,
              name: "ESChatWidget",
              formats: ["iife"],
              fileName: () => `es.chat${suffix}.js`,
            },
            rolldownOptions: { output: { postBanner: banner } },
          }
        : {
            rolldownOptions: {
              input: { style: `${root}/src/styles/es.chat.scss` },
              output: { assetFileNames: `es.chat${suffix}.css` },
            },
          }),
    },
  });
};

for (const [kind, minify] of [
  ["script", false],
  ["script", true],
  ["style", false],
  ["style", true],
]) {
  await run(kind, minify);
}

// CSS assets get no bundler banner; prepend it so every public file says which build it is.
for (const file of ["es.chat.css", "es.chat.min.css"]) {
  const path = new URL(`../${outDir}/${file}`, import.meta.url);
  const css = readFileSync(path, "utf8");
  writeFileSync(path, `${banner}\n${css}`);
}

console.log(`es-chat v${version} (${mode}) → ${outDir}/`);

// npm package payload: only from production builds, so the package always talks to the production API by default.
if (mode === "production") {
  const lib = new URL("../lib/", import.meta.url);
  rmSync(lib, { recursive: true, force: true });
  await build({
    root,
    mode,
    configFile: `${root}/vite.config.ts`,
    logLevel: "warn",
    publicDir: false,
    build: {
      outDir: "lib",
      emptyOutDir: false,
      sourcemap: false,
      minify: false,
      copyPublicDir: false,
      reportCompressedSize: false,
      lib: { entry: `${root}/src/lib.ts`, formats: ["es"], fileName: () => "index.js" },
      rolldownOptions: { output: { banner } },
    },
  });
  execFileSync(process.execPath, [`${root}/node_modules/typescript/bin/tsc`, "-p", `${root}/tsconfig.lib.json`], {
    stdio: "inherit",
  });
  mkdirSync(new URL("cdn/", lib), { recursive: true });
  for (const file of ["es.chat.js", "es.chat.min.js", "es.chat.css", "es.chat.min.css"]) {
    cpSync(new URL(`../${outDir}/${file}`, import.meta.url), new URL(`cdn/${file}`, lib));
  }
  cpSync(new URL(`../${outDir}/es.chat.css`, import.meta.url), new URL("style.css", lib));
  cpSync(new URL(`../${outDir}/es.chat.min.css`, import.meta.url), new URL("style.min.css", lib));
  console.log(`easysocial-chat-widget v${version} → lib/`);
}
