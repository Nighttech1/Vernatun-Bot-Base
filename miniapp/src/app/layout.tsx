import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";

import { TelegramProvider } from "@/lib/telegram/provider";

import "./globals.css";

const century = localFont({
  src: "../../../bot/assets/fonts/bodoni.ttf",
  variable: "--font-century",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Вернатун",
  description: "Telegram Mini App — афиша клуба Вернатун",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#121316",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru" className={`dark h-full ${century.variable}`}>
      <body className="min-h-dvh bg-[var(--bg)] font-sans text-[var(--ink)] antialiased">
        <TelegramProvider>{children}</TelegramProvider>
      </body>
    </html>
  );
}
