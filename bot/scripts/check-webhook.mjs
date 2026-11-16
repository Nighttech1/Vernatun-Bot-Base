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
const r = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
const j = await r.json();
const wh = j.result?.url ?? "";
console.log(wh ? `webhook_set url=${wh}` : "webhook_empty_ok_for_polling");
if (j.result?.pending_update_count != null) {
  console.log(`pending_updates=${j.result.pending_update_count}`);
}
process.exit(0);
