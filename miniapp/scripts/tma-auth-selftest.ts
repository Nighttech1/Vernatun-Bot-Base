import { buildTestInitData } from "../src/lib/telegram/build-test-init-data.js";
import { validateInitData } from "../src/lib/telegram/validate-init-data.js";

const token = process.env.BOT_TOKEN ?? "test-token";
const user = { id: 1, first_name: "Smoke" };

const valid = buildTestInitData(token, user);
if (!validateInitData(valid, token)) {
  console.error("FAIL: valid initData rejected");
  process.exit(1);
}

if (validateInitData("garbage", token)) {
  console.error("FAIL: garbage initData accepted");
  process.exit(1);
}

console.log("tma-auth-selftest: OK");
