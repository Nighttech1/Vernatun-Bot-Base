const fs = require("fs");
const path = require("path");

const envPath = path.join(__dirname, "..", ".env");
let raw;
try {
  raw = fs.readFileSync(envPath, "utf8");
} catch {
  console.log("RESULT:MISSING_FILE");
  process.exit(1);
}

const map = {};
for (const line of raw.split(/\r?\n/)) {
  if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
  const i = line.indexOf("=");
  if (i < 0) continue;
  const k = line.slice(0, i).trim();
  let v = line.slice(i + 1).trim();
  if (
    (v.startsWith('"') && v.endsWith('"')) ||
    (v.startsWith("'") && v.endsWith("'"))
  ) {
    v = v.slice(1, -1);
  }
  map[k] = v;
}

function status(key) {
  const v = map[key];
  if (v == null || String(v).trim() === "") return "EMPTY";
  if (/ВАШ_|YOUR_|CHANGE_ME|^change/i.test(String(v))) return "PLACEHOLDER";
  return "OK";
}

const required = [
  "BOT_TOKEN",
  "TEST_CHAT_ID",
  "MAIN_CHAT_ID",
  "DATABASE_URL",
  "NODE_ENV",
];
for (const k of required) {
  console.log(`${k}=${status(k)}`);
}
const aiOk = ["POLZA_API_KEY", "OPENAI_API_KEY"].some((k) => status(k) === "OK");
console.log(`AI_KEY=${aiOk ? "OK" : "EMPTY"}`);

const allReq = required.every((k) => status(k) === "OK");
console.log(`RESULT:${allReq && aiOk ? "PASS" : "INCOMPLETE"}`);
