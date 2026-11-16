"use client";

import { hapticFeedbackImpactOccurred } from "@telegram-apps/sdk-react";
import { useCallback } from "react";

type ImpactStyle = "light" | "medium" | "heavy" | "rigid" | "soft";

export function useHaptic() {
  const impact = useCallback((style: ImpactStyle = "light") => {
    try {
      hapticFeedbackImpactOccurred(style);
    } catch {
      // no-op in mock / unsupported clients
    }
  }, []);

  return { impact };
}
