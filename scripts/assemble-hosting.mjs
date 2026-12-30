// Puts everything the CDN serves into one folder, the Firebase `public` folder: the WhatsApp widget's files at the root,
// exactly as built, and Web chat under /webchat/v1/.
// Usage: node scripts/assemble-hosting.mjs [--dist <dir>] [--webchat <dir>] [--out-dir <dir>]
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    dist: { type: "string", default: "dist" },
    webchat: { type: "string", default: "dist-webchat" },
    "out-dir": { type: "string", default: "hosting" },
  },
});
const at = (dir, name = "") => new URL(`../${dir}/${name}`, import.meta.url);

rmSync(at(values["out-dir"]), { recursive: true, force: true });
mkdirSync(at(values["out-dir"]));
for (const source of [values.dist, values.webchat]) {
  for (const name of readdirSync(at(source))) {
    // Checked here: what cpSync's own `errorOnExist` does with a folder differs between Node 22 and 24
    if (existsSync(at(values["out-dir"], name))) throw new Error(`Both builds contain ${name}`);
    cpSync(at(source, name), at(values["out-dir"], name), { recursive: true });
  }
}
console.log(`${values.dist}/ + ${values.webchat}/ → ${values["out-dir"]}/`);
