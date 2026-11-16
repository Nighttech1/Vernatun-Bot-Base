import fs from "node:fs/promises";
import { loadBackgroundForModule } from "../src/modules/shared/imageAssets.js";
import { ASSETS_BG_MOD1 } from "../src/modules/shared/paths.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

let hasBg = false;
try {
  await fs.access(`${ASSETS_BG_MOD1}/9.jpg`);
  await fs.access(`${ASSETS_BG_MOD1}/10.jpg`);
  hasBg = true;
} catch {
  console.warn("WARN announce-render-bg:selftest — нет 9.jpg/10.jpg (OK после assets:prepare на VPS)");
}

if (hasBg) {
  const b9 = await loadBackgroundForModule("mod1", "9.jpg");
  const b10 = await loadBackgroundForModule("mod1", "10.jpg");
  assert(b9.length > 1000, "9.jpg buffer");
  assert(b10.length > 1000, "10.jpg buffer");
  assert(b9.compare(b10) !== 0, "9.jpg и 10.jpg должны быть разными файлами");
}

console.log("OK announce-render-bg:selftest");
