import fs from "node:fs";
import path from "node:path";

const DEBUG_ENDPOINT = "http://127.0.0.1:7456/ingest/eb1cd2a1-2a62-4de5-8f2d-3e1899b1f280";
const SESSION_ID = "7cff56";
const LOG_NAME = "debug-7cff56.log";

/** Debug-session NDJSON: fetch (local ingest) + file (VPS cwd) + console. */
export function agentDebugLog(
  location: string,
  message: string,
  data: Record<string, unknown>,
  hypothesisId: string,
  runId = "pre-fix",
): void {
  const payload = {
    sessionId: SESSION_ID,
    runId,
    hypothesisId,
    location,
    message,
    data,
    timestamp: Date.now(),
  };
  // #region agent log
  fetch(DEBUG_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Debug-Session-Id": SESSION_ID,
    },
    body: JSON.stringify(payload),
  }).catch(() => {});
  try {
    fs.appendFileSync(path.join(process.cwd(), LOG_NAME), `${JSON.stringify(payload)}\n`, "utf8");
  } catch {
    /* ignore */
  }
  console.log(`[debug-${SESSION_ID}]`, hypothesisId, location, message, JSON.stringify(data));
  // #endregion
}
