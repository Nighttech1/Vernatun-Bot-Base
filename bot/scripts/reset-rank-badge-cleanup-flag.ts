import { prisma } from "../src/db.js";

await prisma.contentConfig.upsert({
  where: { id: 1 },
  create: { id: 1, rankBadgeAdminCleanupDone: false },
  update: { rankBadgeAdminCleanupDone: false },
});
console.log("rankBadgeAdminCleanupDone = false");
await prisma.$disconnect();
