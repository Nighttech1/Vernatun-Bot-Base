// Run on the VPS only. Keep database credentials and the bot token out of logs and arguments.
const { readFileSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { parse } = require("/opt/vernatun-bot/bot/node_modules/dotenv");
const cfg = parse(readFileSync("/opt/vernatun-bot/.env"));
const expectedUrl = "https://vernatunspeakclub.com/club-app";
const api = async (method, params, form = false) => {
  const { Telegram } = require("/opt/vernatun-bot/bot/node_modules/telegraf");
  const { createTelegramProxyAgent } = await import("file:///opt/vernatun-bot/bot/dist/telegram/proxy.js");
  let proxy = cfg.TELEGRAM_PROXY_URL;
  if (!proxy) {
    const pid = spawnSync("systemctl", ["show", "vernatun-bot", "-p", "MainPID", "--value"], {encoding:"utf8"}).stdout.trim();
    if (/^[1-9][0-9]*$/.test(pid)) {
      const entry = readFileSync("/proc/" + pid + "/environ","utf8").split("\0").find(v=>v.startsWith("TELEGRAM_PROXY_URL="));
      if (entry) proxy = entry.slice("TELEGRAM_PROXY_URL=".length);
    }
  }
  const agent = createTelegramProxyAgent(proxy);
  try {
    if (form) {
      const fetch = require("/opt/vernatun-bot/bot/node_modules/node-fetch");
      const body = new URLSearchParams();
      for (const [k,v] of Object.entries(params)) body.set(k, typeof v==="object" ? JSON.stringify(v) : v);
      const response = await fetch("https://api.telegram.org/bot" + cfg.BOT_TOKEN + "/" + method + "?verify=" + Date.now(), {
        method:"POST", body, agent, timeout:12000, headers:{"cache-control":"no-cache"}
      });
      const data = await response.json();
      if (!data.ok) throw Error("Rejected Telegram method");
      return data.result;
    }
    return await new Telegram(cfg.BOT_TOKEN, agent ? {agent} : {}).callApi(method, params, {signal:AbortSignal.timeout(20000)});
  } catch (error) {
    const reason = String(error?.response?.description || "").replace(/https?:\/\/\S+/g,"[url]").slice(0,160);
    throw Error("Telegram " + method + " failed " + reason);
  } finally { agent?.destroy(); }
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
  } else if (op === "history") {
    process.env.DATABASE_URL = cfg.DATABASE_URL;
    const {PrismaClient} = require("/opt/vernatun-bot/bot/node_modules/@prisma/client");
    const db = new PrismaClient();
    try {
      const rows = await db.$queryRaw`SELECT migration_name, finished_at, checksum FROM "_prisma_migrations" WHERE rolled_back_at IS NULL`;
      const {readdirSync, existsSync} = require("node:fs");
      const {createHash} = require("node:crypto");
      const pending = new Set(readdirSync(file).filter(n=>existsSync(file+"/"+n+"/migration.sql")));
      for (const row of rows) {
        if (!row.finished_at || !pending.delete(row.migration_name)) throw Error("Unexpected database migration state");
        if(row.migration_name==="20261123160000_calendar" && row.checksum !== createHash("sha256").update(readFileSync(file+"/"+row.migration_name+"/migration.sql")).digest("hex")) throw Error("Previous calendar migration differs");
      }
      if ([...pending].some(n=>n!=="20261123160000_calendar")) throw Error("Unrelated pending migration");
      console.log("Verified migration history; pending:", pending.size);
    } finally { await db.$disconnect(); }
  } else if (op === "migrate") {
    const r = spawnSync("/opt/vernatun-bot/bot/node_modules/.bin/prisma", ["migrate","deploy","--schema", file], {env:{...process.env,DATABASE_URL:cfg.DATABASE_URL},stdio:["ignore","pipe","pipe"]});
    if (r.status !== 0) throw Error("Prisma migrate deploy failed " + (String(r.stderr).match(/P\d{4}/)||[""])[0]);
  } else if (op === "save-menu") {
    console.log("Bot verified: @" + (await api("getMe",{})).username);
    writeFileSync(file, JSON.stringify(await api("getChatMenuButton",{})), {mode:0o600});
  } else if (op === "restore-menu") {
    await api("setChatMenuButton",{menu_button:JSON.parse(readFileSync(file,"utf8"))});
  } else if (op === "configure-menu") {
    const result = await api("setChatMenuButton",{menu_button:{type:"web_app",text:"Расписание и запись",web_app:{url:expectedUrl}}},true);
    if (result !== true) throw Error("Telegram did not confirm menu change");
    console.log("Telegram accepted menu change");
  } else if (op === "verify-menu") {
    const menu = await api("getChatMenuButton",{},true);
    if (menu.type !== "web_app" || menu.text !== "Расписание и запись" || menu.web_app?.url !== expectedUrl) throw Error("Menu has not switched (type=" + menu.type + ")");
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
