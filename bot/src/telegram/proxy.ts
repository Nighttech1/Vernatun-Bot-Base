import type { Agent } from "node:http";
import fetch from "node-fetch";
import { SocksProxyAgent } from "socks-proxy-agent";

/** One shared agent for polling, Bot API calls and Telegram file downloads. */
export function createTelegramProxyAgent(raw: string | null | undefined): SocksProxyAgent | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const url = new URL(raw.trim());
    if (!["socks5:", "socks5h:"].includes(url.protocol) || !url.hostname) throw new Error();
    return new SocksProxyAgent(url, { keepAlive: true });
  } catch {
    // Proxy credentials must not appear in validation errors or logs.
    throw new Error("TELEGRAM_PROXY_URL: expected a valid socks5:// or socks5h:// proxy URL");
  }
}

/** Global fetch ignores Node HTTP agents, so Telegram files use node-fetch. */
export async function fetchTelegramFile(url: URL, agent?: Agent) {
  try {
    return await fetch(url.href, { agent, timeout: 60_000 });
  } catch {
    // Telegram file URLs contain the bot token; never repeat them in an error.
    throw new Error("Telegram file download failed");
  }
}
