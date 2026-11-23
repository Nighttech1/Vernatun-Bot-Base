"use client";

import { useEffect, type ReactNode } from "react";

import { setupMockTelegramEnv } from "./mock-webapp";

let sdkInitialized = false;

export function TelegramProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (sdkInitialized) return;
    sdkInitialized = true;

    async function boot() {
      try {
        const sdk = await import("@telegram-apps/sdk-react");
        const {
          bindThemeParamsCssVars,
          expandViewport,
          init,
          isTMA,
          isViewportMounted,
          miniApp,
          mountThemeParams,
          mountViewport,
          themeParams,
        } = sdk;

        if (!isTMA() && process.env.NODE_ENV === "development" && ["localhost", "127.0.0.1"].includes(location.hostname)) setupMockTelegramEnv();
        if (!isTMA()) return;

        try {
          init();
        } catch (error) {
          console.warn("[TelegramProvider] init skipped:", error);
          return;
        }

        if (miniApp.mountSync.isAvailable()) miniApp.mountSync();
        if (miniApp.ready.isAvailable()) miniApp.ready();
        if (!themeParams.isMounted() && mountThemeParams.isAvailable()) {
          mountThemeParams();
        }
        if (bindThemeParamsCssVars.isAvailable()) bindThemeParamsCssVars();
        if (mountViewport.isAvailable() && !isViewportMounted()) {
          void mountViewport({ timeout: 3000 }).catch(() => undefined);
        }
        if (expandViewport.isAvailable()) expandViewport();
      } catch (error) {
        console.warn("[TelegramProvider] mock/sdk boot skipped:", error);
      }
    }

    void boot();
  }, []);

  return <>{children}</>;
}
