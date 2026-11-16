import {
  mod1BackgroundFilenameForNumber,
  pickMod1BackgroundForAnnounce,
  resolveMod1BackgroundByNumber,
} from "../src/modules/vocabRenderer/backgroundsCsv.js";
import { extractBackgroundNumberFromBrief } from "../src/modules/preflightPoster/generateAnnounce.js";

const USER_EXACT =
  "суббота 13 июня 16:00, SunVolley ул. Радио 23/9, играем в волейбол, фон 9 в описании укажи что после волейбола мы пойдем в греческий ресторан!";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

assert(extractBackgroundNumberFromBrief(USER_EXACT) === 9, "brief extracts 9 not 10");
assert(mod1BackgroundFilenameForNumber(9).includes("9.jpg"), "candidates include 9.jpg");

const n = extractBackgroundNumberFromBrief(USER_EXACT);
const pick = await pickMod1BackgroundForAnnounce({ backgroundNumber: n });
if (!pick.ok) {
  console.warn(
    "WARN announce-background-pick:selftest — no local backgrounds (OK on VPS after assets:prepare):",
    pick.error,
  );
} else {
  assert(pick.pickedBy === "number", `pickedBy number got ${pick.pickedBy}`);
  assert(pick.filename === "9.jpg", `filename got ${pick.filename}`);
  const resolved = await resolveMod1BackgroundByNumber(9);
  assert(resolved === "9.jpg", `resolve(9) got ${resolved}`);
}

/** Номер из брифа важнее preset (баг перегенерации: preset 10.jpg при фон 9). */
const beatPreset = await pickMod1BackgroundForAnnounce({
  backgroundNumber: 9,
  presetFilename: "10.jpg",
});
if (beatPreset.ok) {
  assert(beatPreset.pickedBy === "number", `number beats preset: ${beatPreset.pickedBy}`);
  assert(beatPreset.filename === "9.jpg", `number beats preset file: ${beatPreset.filename}`);
} else {
  console.warn("WARN number-beats-preset skipped (no 9.jpg locally)");
}

console.log("OK announce-background-pick:selftest");
