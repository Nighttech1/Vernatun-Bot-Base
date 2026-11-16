import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ASSETS_BG_MOD1 } from "../src/modules/shared/paths.js";

const botDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(botDir, "..");
const sourceDir = path.join(repoRoot, "announce pictures");

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

function leadingNumber(file: string): number | null {
  const base = path.basename(file, path.extname(file));
  if (!/^\d+$/.test(base)) return null;
  const n = parseInt(base, 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

let entries: string[] = [];
try {
  entries = await fs.readdir(sourceDir);
} catch {
  console.warn("WARN announce-bg-source-map:selftest — нет папки announce pictures");
  console.log("OK announce-bg-source-map:selftest (skipped)");
  process.exit(0);
}

const numbered = entries.filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && leadingNumber(f) != null);
assert(numbered.length >= 10, `need numbered sources, got ${numbered.length}`);

for (const n of [9, 10, 30]) {
  const src = numbered.find((f) => leadingNumber(f) === n);
  assert(src != null, `source file ${n} missing in announce pictures`);
  const out = path.join(ASSETS_BG_MOD1, `${n}.jpg`);
  const st = await fs.stat(out);
  assert(st.size > 1000, `${n}.jpg too small after prepare`);
}

console.log("OK announce-bg-source-map:selftest", {
  numberedSources: numbered.length,
  map: "N.jpg -> backgrounds_mod1/N.jpg",
});
