/**
 * Smoke test for TMA read APIs (requires DATABASE_URL + BOT_TOKEN in ../.env).
 * Usage: npx dotenv-cli -e ../.env -- tsx scripts/tma-api-smoke.ts
 */
import { buildTestInitData } from "../src/lib/telegram/build-test-init-data.js";

const token = process.env.BOT_TOKEN;
const base = process.env.TMA_SMOKE_BASE ?? "http://127.0.0.1:3000";

if (!token) {
  console.error("FAIL: BOT_TOKEN missing");
  process.exit(1);
}

const initData = buildTestInitData(token, {
  id: 999001,
  first_name: "Smoke",
  username: "smoke_test",
});

const headers = { Authorization: `tma ${initData}` };

async function get(path: string) {
  const res = await fetch(`${base}${path}`, { headers });
  const body = await res.text();
  return { status: res.status, body };
}

const unauthorized = await fetch(`${base}/api/events`);
if (unauthorized.status !== 401) {
  console.error("FAIL: expected 401 without auth, got", unauthorized.status);
  process.exit(1);
}

const departments = await get("/api/departments");
if (departments.status !== 200) {
  console.error("FAIL: /api/departments", departments.status, departments.body);
  process.exit(1);
}

const events = await get("/api/events");
if (events.status !== 200) {
  console.error("FAIL: /api/events", events.status, events.body);
  process.exit(1);
}

const deptJson = JSON.parse(departments.body) as { departments: unknown[] };
const evJson = JSON.parse(events.body) as { events: unknown[] };

if (deptJson.departments.length < 5) {
  console.error("FAIL: expected >=5 departments");
  process.exit(1);
}

if (evJson.events.length < 8) {
  console.error("FAIL: expected >=8 events");
  process.exit(1);
}

console.log("tma-api-smoke: OK", {
  departments: deptJson.departments.length,
  events: evJson.events.length,
});
