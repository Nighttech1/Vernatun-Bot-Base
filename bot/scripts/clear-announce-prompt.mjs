import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
try {
  const r = await prisma.contentConfig.update({
    where: { id: 1 },
    data: { announceGenerationSystemPrompt: null },
  });
  console.log("OK cleared announceGenerationSystemPrompt for content_config id=", r.id);
} finally {
  await prisma.$disconnect();
}
