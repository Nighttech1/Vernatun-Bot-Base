import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import { requirePrivateCartelMember, isCartelMember } from "../../admin/cartelAuth.js";
import {
  DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT,
  resolveAnnounceGenerationSystemPrompt,
} from "./generateAnnounce.js";
import { clearAwaitingAnnounceBrief } from "./registerPreflightPoster.js";
import {
  armAwaitingAnnouncePromptReplace,
  clearAwaitingAnnouncePromptReplace,
  isAwaitingAnnouncePromptReplace,
} from "./announcePromptAwait.js";

export {
  clearAwaitingAnnouncePromptReplace,
  isAwaitingAnnouncePromptReplace,
} from "./announcePromptAwait.js";

const TELEGRAM_MSG_SAFE = 4000;

function chunkUtf16(s: string, maxLen: number): string[] {
  if (s.length <= maxLen) return [s];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += maxLen) {
    out.push(s.slice(i, i + maxLen));
  }
  return out;
}

async function replyLongText(ctx: Context, text: string): Promise<void> {
  for (const part of chunkUtf16(text, TELEGRAM_MSG_SAFE)) {
    await ctx.reply(part);
  }
}

/**
 * /announce_prompt — показать системный промпт «📋 Анонс» /draft_post и сохранить новый следующим сообщением.
 * Кнопка панели: «Промт анонса» → tap_announce_prompt.
 */
export function registerAnnouncePromptSetup(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
): void {
  bot.command("announce_prompt", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;

    clearAwaitingAnnounceBrief(uid);

    const effective = await resolveAnnounceGenerationSystemPrompt(prisma);
    const row = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: { announceGenerationSystemPrompt: true },
    });
    const hasCustom = !!(row?.announceGenerationSystemPrompt?.trim());

    await ctx.reply(
      hasCustom
        ? "Ниже — текущий сохранённый системный промпт для «📋 Анонс» (/draft_post). " +
            "Следующим сообщением пришлите новый промпт целиком или слово сброс — вернуть встроенный."
        : "Сейчас действует встроенный промпт по умолчанию (полный текст ниже). " +
            "Чтобы задать свой на все будущие анонсы — следующим сообщением пришлите новый промпт целиком.",
    );
    await replyLongText(ctx, effective);
    armAwaitingAnnouncePromptReplace(uid);
  });

  bot.on("message", async (ctx, next) => {
    if (ctx.chat?.type !== "private") return next();
    const uid = ctx.from?.id;
    if (uid == null) return next();
    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return next();

    if (!isAwaitingAnnouncePromptReplace(uid)) return next();

    const cartel = await isCartelMember(prisma, env, uid);
    if (!cartel) {
      clearAwaitingAnnouncePromptReplace(uid);
      return next();
    }

    const t = msg.text.trim();
    if (t.startsWith("/")) {
      clearAwaitingAnnouncePromptReplace(uid);
      return next();
    }

    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    clearAwaitingAnnouncePromptReplace(uid);

    if (/^сброс$/i.test(t) || t === "-" || /^default$/i.test(t)) {
      await prisma.contentConfig.update({
        where: { id: 1 },
        data: { announceGenerationSystemPrompt: null },
      });
      await ctx.reply(
        "Промпт сброшен к встроенному по умолчанию. Следующие «📋 Анонс» / /draft_post используют его.",
      );
      return;
    }

    if (!t) {
      await ctx.reply("Пустое сообщение — промпт не изменён. Снова: /announce_prompt или кнопка «Промт анонса».");
      return;
    }

    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { announceGenerationSystemPrompt: t },
    });
    await ctx.reply(
      `Промпт сохранён (${t.length} символов). Новые анонсы («📋 Анонс» / /draft_post) будут генерироваться с этой инструкцией.`,
    );
  });
}

/** Для selftest / справки. */
export function defaultAnnouncePromptPreview(): string {
  return DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT;
}
