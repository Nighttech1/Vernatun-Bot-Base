import { serializeLaunchParamsQuery } from "@telegram-apps/transformers";
import { mockTelegramEnv } from "@telegram-apps/sdk-react";

export const MOCK_USER = {
  id: 123456789,
  first_name: "Алексей",
  last_name: "Вернатунов",
  username: "vernatun_dev",
  language_code: "ru",
  allows_write_to_pm: true,
};

/**
 * Mock Telegram Mini App environment for browser dev (no Telegram client).
 * Call once before SDK init when not running inside Telegram.
 */
export function setupMockTelegramEnv(): void {
  const launchParams = serializeLaunchParamsQuery({
    tgWebAppPlatform: "tdesktop",
    tgWebAppVersion: "8.0",
    tgWebAppThemeParams: {
      bg_color: "#121316",
      text_color: "#F5F5F7",
      hint_color: "#A8A8AD",
      link_color: "#C86446",
      button_color: "#C86446",
      button_text_color: "#FFFFFF",
      secondary_bg_color: "#1A1C20",
    },
    tgWebAppData: {
      auth_date: new Date(),
      hash: "mock_hash_dev_only",
      signature: "mock_signature_dev_only",
      user: MOCK_USER,
    },
  });

  mockTelegramEnv({
    resetPostMessage: true,
    launchParams,
    onEvent(event, next) {
      const [method] = event;
      if (method === "web_app_request_viewport") {
        return;
      }
      next();
    },
  });
}
