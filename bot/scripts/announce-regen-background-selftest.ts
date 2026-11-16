import { extractBackgroundNumberFromBrief } from "../src/modules/preflightPoster/generateAnnounce.js";
import { pickMod1BackgroundForAnnounce } from "../src/modules/vocabRenderer/backgroundsCsv.js";

const SOURCE =
  "суббота 13 июня 16:00, SunVolley ул. Радио 23/9, играем в волейбол, фон 9 в описании укажи что после волейбола мы пойдем в греческий ресторан!";

/** Бриф перегенерации без «фон N» (как раньше собирал CB_REGEN). */
const REGEN_BRIEF =
  "Тема: ИГРАЕМ В ВОЛЕЙБОЛ\nДата: 13 июня 2026\nВремя: 16:00\nМесто: SunVolley ул. Радио 23/9\nПриходите на игру!\nПодпись внизу постера: ՍՊԱՍՈՒՆ ԵՆՔ ՔԵԶ!";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const storedBgNumber = extractBackgroundNumberFromBrief(SOURCE);
assert(storedBgNumber === 9, `source bg ${storedBgNumber}`);
assert(extractBackgroundNumberFromBrief(REGEN_BRIEF) === null, "regen brief has no bg number");

const regenPick = await pickMod1BackgroundForAnnounce({
  backgroundNumber: storedBgNumber,
  presetFilename: "10.jpg",
});
if (!regenPick.ok) {
  console.warn("WARN announce-regen-background:selftest — no backgrounds locally:", regenPick.error);
} else {
  assert(regenPick.pickedBy === "number", `regen pickBy ${regenPick.pickedBy}`);
  assert(regenPick.filename === "9.jpg", `regen file ${regenPick.filename}`);
}

console.log("OK announce-regen-background:selftest");
