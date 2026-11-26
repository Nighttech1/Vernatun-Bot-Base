import { createServer } from "node:http";
import { chmod } from "node:fs/promises";
import { validateInitData } from "../calendar/telegramInit.js";
import { listCheckinUserIds, upsertCheckinUser } from "./usersCsv.js";

// The parent directory is owned by the bot. Only the existing bot process writes users.csv.
export const familySocket = "/run/vernatun-family/invites.sock";

export async function listenForFamilySubscriptions(token: string, path = familySocket) {
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    if (req.url !== "/invites" || !["GET", "POST"].includes(req.method || "")) {
      res.writeHead(404).end("{}");
      return;
    }
    const header = req.headers.authorization ?? "";
    const verified = header.startsWith("tma ") && validateInitData(header.slice(4), token);
    if (!verified || !Number.isSafeInteger(verified.user.id) || verified.user.id <= 0) {
      res.writeHead(401).end("{}");
      return;
    }
    const user = verified.user;
    try {
      if (req.method === "POST") {
        await upsertCheckinUser(user.id, { firstName: user.first_name, username: user.username });
        res.end(JSON.stringify({ subscribed: true }));
      } else {
        res.end(JSON.stringify({ subscribed: (await listCheckinUserIds()).includes(user.id) }));
      }
    } catch {
      res.writeHead(503).end("{}");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  try {
    await chmod(path, 0o666);
  } catch (error) {
    server.close();
    throw error;
  }
  return server;
}
