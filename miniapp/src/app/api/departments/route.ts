import { prisma } from "@/lib/db";
import { apiError } from "@/lib/api/api-error";
import { requireAuth } from "@/lib/telegram/require-auth";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth) {
    return apiError("UNAUTHORIZED", "Требуется авторизация Telegram");
  }

  const departments = await prisma.department.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: "asc" },
    include: {
      _count: {
        select: {
          events: {
            where: { status: "published", startAt: { gte: new Date() } },
          },
        },
      },
    },
  });

  return Response.json({
    departments: departments.map((d) => ({
      slug: d.slug,
      title: d.title,
      icon: d.icon,
      eventCount: d._count.events,
    })),
  });
}
