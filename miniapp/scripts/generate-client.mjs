import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

// Generate into this application's node_modules even when bot has its own installation.
const directory = await mkdtemp(".prisma-schema-");
try {
  const schema = join(directory, "schema.prisma");
  await copyFile("../bot/prisma/schema.prisma", schema);
  execFileSync(
    process.execPath,
    ["node_modules/prisma/build/index.js", "generate", "--schema", schema],
    { stdio: "inherit" },
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
