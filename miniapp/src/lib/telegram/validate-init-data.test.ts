import { describe, expect, it } from "vitest";

import { buildTestInitData } from "@/lib/telegram/build-test-init-data";
import { validateInitData } from "@/lib/telegram/validate-init-data";

const BOT_TOKEN = "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11";
const TEST_USER = {
  id: 424242,
  first_name: "Test",
  last_name: "User",
  username: "test_user",
};

describe("validateInitData", () => {
  it("accepts valid initData", () => {
    const raw = buildTestInitData(BOT_TOKEN, TEST_USER);
    const result = validateInitData(raw, BOT_TOKEN);
    expect(result).not.toBeNull();
    expect(result?.user.id).toBe(TEST_USER.id);
    expect(result?.user.username).toBe("test_user");
  });

  it("rejects invalid hash", () => {
    const params = new URLSearchParams(buildTestInitData(BOT_TOKEN, TEST_USER));
    params.set("hash", "a".repeat(64));
    expect(validateInitData(params.toString(), BOT_TOKEN)).toBeNull();
  });

  it("rejects expired auth_date", () => {
    const expired = Math.floor(Date.now() / 1000) - 86401;
    const raw = buildTestInitData(BOT_TOKEN, TEST_USER, expired);
    expect(validateInitData(raw, BOT_TOKEN)).toBeNull();
  });

  it("rejects garbage input", () => {
    expect(validateInitData("not-valid", BOT_TOKEN)).toBeNull();
  });
});
