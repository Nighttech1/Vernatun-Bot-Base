import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";

import { TelegramProvider } from "@/lib/telegram/provider";

import "./globals.css";

const notoDisplay = localFont({
  src: "./fonts/NotoSerifDisplay.woff2",
  weight: "100 900",
  variable: "--font-noto-display",
  display: "swap",
});
const armenian = localFont({
  src: "../../../bot/resources/fonts/NotoSansArmenian.ttf",
  variable: "--font-armenian",
  preload: false,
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
  themeColor: "#ffffff",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru" className={`h-full ${notoDisplay.variable} ${armenian.variable}`}>
      <body className="min-h-dvh bg-[var(--bg)] font-sans text-[var(--ink)] antialiased">
        <TelegramProvider>{children}</TelegramProvider>
      </body>
    </html>
  );
}
