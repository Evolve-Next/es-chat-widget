// Puts everything the CDN serves into one folder, the Firebase `public` folder: the WhatsApp widget's files at the root,
// exactly as built, and Web chat under /webchat/v1/.
// Usage: node scripts/assemble-hosting.mjs [--dist <dir>] [--webchat <dir>] [--out-dir <dir>]
import { cpSync, rmSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    dist: { type: "string", default: "dist" },
    webchat: { type: "string", default: "dist-webchat" },
    "out-dir": { type: "string", default: "hosting" },
  },
});
const at = (dir) => new URL(`../${dir}/`, import.meta.url);

rmSync(at(values["out-dir"]), { recursive: true, force: true });
for (const source of [values.dist, values.webchat]) {
  cpSync(at(source), at(values["out-dir"]), { recursive: true, force: false, errorOnExist: true });
}
console.log(`${values.dist}/ + ${values.webchat}/ → ${values["out-dir"]}/`);
