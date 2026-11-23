export function miniAppUrl() {
  try {
    const u = new URL(process.env.VERNATUN_MINIAPP_URL || "");
    if (u.protocol === "https:" && !u.username && !u.password) return u.href;
  } catch {
    /* Feature is disabled until its public origin is configured. */
  }
  return null;
}
