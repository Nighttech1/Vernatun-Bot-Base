import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, "..", "..", ".env");
const text = fs.readFileSync(envPath, "utf8");
const m = text.match(/^BOT_TOKEN=(.+)$/m);
const token = m?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
if (!token) {
  console.error("no_token");
  process.exit(1);
}
const r = await fetch(`https://api.telegram.org/bot${token}/getMe`);
const j = await r.json();
process.stdout.write(j.ok ? "telegram_ok\n" : `telegram_fail ${JSON.stringify(j)}\n`);
process.exit(j.ok ? 0 : 1);
