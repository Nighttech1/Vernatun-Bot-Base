// Run on the VPS only. Keep database credentials and the bot token out of logs and arguments.
const { readFileSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { parse } = require("/opt/vernatun-bot/bot/node_modules/dotenv");
const cfg = parse(readFileSync("/opt/vernatun-bot/.env"));
const expectedUrl = "https://vernatunspeakclub.com/club-app";
const api = async (method, params) => {
  const response = await fetch("https://api.telegram.org/bot" + cfg.BOT_TOKEN + "/" + method, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error("Telegram HTTP " + response.status + " for " + method);
  const data = await response.json();
  if (!data.ok) throw Error("Telegram refused " + method);
  return data.result;
};
async function main() {
  const [op, file] = process.argv.slice(2);
  if (!cfg.BOT_TOKEN || !cfg.DATABASE_URL) throw Error("Missing bot runtime configuration");
  if (op === "env") {
    const lines = ["BOT_TOKEN","DATABASE_URL"].map(k => {
      const v = cfg[k]; if (/[\r\n]/.test(v)) throw Error("Multiline setting " + k);
      return k + '="' + v.replace(/[\\"]/g, c => "\\" + c) + '"';
    });
    writeFileSync(file, lines.join("\n") + "\n", {mode: 0o600});
  } else if (op === "backup") {
    const u = new URL(cfg.DATABASE_URL);
    const r = spawnSync("pg_dump", ["-Fc", "-f", file], {env:{...process.env, PGHOST:u.hostname, PGPORT:u.port||"5432", PGUSER:decodeURIComponent(u.username), PGPASSWORD:decodeURIComponent(u.password), PGDATABASE:decodeURIComponent(u.pathname.slice(1))}});
    if (r.status !== 0) throw Error("pg_dump failed");
  } else if (op === "migrate") {
    const r = spawnSync("/opt/vernatun-bot/bot/node_modules/.bin/prisma", ["migrate","deploy","--schema", file], {env:{...process.env,DATABASE_URL:cfg.DATABASE_URL},stdio:["ignore","pipe","pipe"]});
    if (r.status !== 0) throw Error("Prisma migrate deploy failed " + (String(r.stderr).match(/P\d{4}/)||[""])[0]);
  } else if (op === "save-menu") {
    writeFileSync(file, JSON.stringify(await api("getChatMenuButton",{})), {mode:0o600});
  } else if (op === "restore-menu") {
    await api("setChatMenuButton",{menu_button:JSON.parse(readFileSync(file,"utf8"))});
  } else if (op === "verify-menu") {
    const menu = await api("getChatMenuButton",{});
    if (menu.type !== "web_app" || menu.text !== "Расписание и запись" || menu.web_app?.url !== expectedUrl) throw Error("Menu has not switched");
    console.log("Telegram menu verified");
  } else if (op === "calendar") {
    process.env.DATABASE_URL = cfg.DATABASE_URL;
    const {PrismaClient} = require("/opt/vernatun-bot/bot/node_modules/@prisma/client");
    const {refreshCalendar} = await import("file:///opt/vernatun-bot/bot/dist/modules/calendar/service.js");
    const db = new PrismaClient();
    try {
      const sync = await refreshCalendar(db,true);
      if (sync.stale || !sync.updatedAt) throw Error("Public calendar feed sync failed");
      console.log("Published upcoming events:",await db.event.count({where:{sourceId:{not:null},status:"published",startAt:{gt:new Date()}}}));
    } finally { await db.$disconnect(); }
  } else throw Error("Unsupported operation");
}
main().catch(e=>{console.error(e.message?.replace(/postgres(?:ql)?:\/\/\S+/gi,"[database]"));process.exitCode=1});
