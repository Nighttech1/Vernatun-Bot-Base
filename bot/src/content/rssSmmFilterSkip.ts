import type { PrismaClient } from "@prisma/client";

/** Запоминаем материал как отсеянный SMM-фильтром, чтобы не перебирать его снова. */
export async function recordRssSmmFilterSkip(prisma: PrismaClient, dedupeKey: string): Promise<void> {
  await prisma.rssSmmFilterSkip.upsert({
    where: { dedupeKey },
    create: { dedupeKey },
    update: { skippedAt: new Date() },
  });
}
