import { randomUUID } from "node:crypto";
import { Markup, Input, type Context, type Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import type { AiEnvKeys } from "../../llm/keys.js";
import { requirePrivateCartelMember } from "../../admin/cartelAuth.js";
import { clearAwaitingAnnounceBrief } from "../preflightPoster/registerPreflightPoster.js";
import { onVocabularyReady, vocabularySource } from "../../content/articleDesk.js";
import { formatPublishDestinationsHint, resolvePublishDestinations } from "../shared/publishTargets.js";
import { generateSubscriptionVocab } from "./subscriptionVocab.js";
import { renderSubscriptionVocabCard } from "./renderSubscriptionVocabCard.js";
import { publishSubscriptionVocabApproved, vocabPhotoOptions } from "./publishVocab.js";
import { resolveAnnouncementTopic } from "../broadcaster/announcementTopic.js";

export const CB_VOCAB_CARD = "pf_vocab_start";
type Draft = { hash?:string; id: string; png: Buffer; caption: string };
type Active = { id: string; controller: AbortController };
type FlowDependencies = { load: ()=>Promise<{announceText:string;publishedAt:string;topicTitle?:string|null;hash?:string;claim?:()=>Promise<boolean>} | null>; generate: typeof generateSubscriptionVocab; render: typeof renderSubscriptionVocabCard; publish: typeof publishSubscriptionVocabApproved };
const defaults: FlowDependencies = { load: vocabularySource, generate: generateSubscriptionVocab, render: renderSubscriptionVocabCard, publish: publishSubscriptionVocabApproved };

/** Every action is bound to its preview; one generation/publish owner per admin. */
export function createSubscriptionVocabFlow(bot: Telegraf, env: EnvShape, deps: FlowDependencies = defaults) {
  const active = new Map<number, Active>(), drafts = new Map<number, Draft>(), publishing = new Set<number>();
  const keyboard = (id: string) => Markup.inlineKeyboard([
    [Markup.button.callback("✅ Одобрить и отправить", `pf_vocab_ok:${id}`)],
    [Markup.button.callback("🔄 Создать заново", `pf_vocab_regen:${id}`)],
    [Markup.button.callback("❌ Отменить", `pf_vocab_cancel:${id}`)],
  ]);
  async function start(uid: number, expected?:string): Promise<void> {
    if (active.has(uid) || publishing.has(uid)) { await bot.telegram.sendMessage(uid, "Карточка уже создаётся или отправляется. Дождитесь результата."); return; }
    const current = { id: randomUUID(), controller: new AbortController() };
    active.set(uid, current); drafts.delete(uid);
    const cancelled = () => current.controller.signal.aborted || active.get(uid) !== current;
    try {
      const source = await deps.load();
      if (cancelled()) return;
      if (expected && source?.hash!==expected) return;
      if (!source) { await bot.telegram.sendMessage(uid, "Карточка станет доступна после публикации анонса и статьи к ближайшей встрече. Статус статьи — /articles."); return; }
      if (!expected && source.claim) await source.claim();
      const topicTitle = resolveAnnouncementTopic(source.announceText, source.topicTitle);
      if (!topicTitle) { await bot.telegram.sendMessage(uid, "Не найдено точное название темы опубликованного анонса. Опубликуйте анонс с явной строкой «Тема: …». Придумывать или переименовывать тему карточка не будет."); return; }
      const hint = formatPublishDestinationsHint(resolvePublishDestinations(env));
      await bot.telegram.sendMessage(uid, `🎓 Готовлю карточку к обсуждению «${topicTitle}». В ней будут 4 слова и 4 короткие фразы с произношением русскими буквами и переводом. Фон и лексику готовит Codex по подписке ChatGPT. Это может занять несколько минут.\n\nПосле одобрения: ${hint}`, Markup.inlineKeyboard([[Markup.button.callback("❌ Отменить", `pf_vocab_cancel:${current.id}`)]]));
      if (cancelled()) return;
      const generated = await deps.generate(source.announceText, source.publishedAt, { topicTitle, signal: current.controller.signal });
      if (cancelled()) return;
      if (!generated.ok) { await bot.telegram.sendMessage(uid, generated.error); return; }
      if (generated.topicTitle !== topicTitle) { await bot.telegram.sendMessage(uid, "Генератор изменил название темы. Карточка не отправлена; попробуйте снова."); return; }
      const rendered = await deps.render(generated.words, generated.photo, topicTitle);
      if (cancelled()) return;
      if (!rendered.ok) { await bot.telegram.sendMessage(uid, rendered.error); return; }
      const caption = generated.postIntro;
      await bot.telegram.sendPhoto(uid, Input.fromBuffer(rendered.png, "vocab-card.png"), { ...vocabPhotoOptions(caption), ...keyboard(current.id) });
      if (!cancelled()) drafts.set(uid, { hash:source.hash, id: current.id, png: rendered.png, caption });
    } catch {
      if (!cancelled()) await bot.telegram.sendMessage(uid, "Не удалось создать карточку. Публикация не выполнялась; попробуйте снова.").catch(() => {});
    } finally { if (active.get(uid) === current) active.delete(uid); }
  }
  async function approve(uid: number, id: string): Promise<boolean> {
    const draft = drafts.get(uid);
    if (!draft || draft.id !== id || active.has(uid) || publishing.has(uid)) return false;
    drafts.delete(uid); publishing.add(uid);
    try {
      if (draft.hash && (await deps.load())?.hash!==draft.hash) return false;
      const result = await deps.publish(bot.telegram, env, { imagePng: draft.png, postIntro: draft.caption });
      await bot.telegram.sendMessage(uid, result.ok ? `✅ Карточка опубликована: ${result.sent}.${result.warnings ? `\n${result.warnings}` : ""}` : `Не удалось подтвердить публикацию: ${result.error}\nАвтоматического повтора нет. Проверьте назначения перед новой отправкой.`);
      return true;
    } finally { publishing.delete(uid); }
  }
  function cancel(uid: number, id: string): boolean {
    const generation = active.get(uid), draft = drafts.get(uid);
    if (generation?.id === id) { generation.controller.abort(); drafts.delete(uid); return true; }
    if (draft?.id === id) { drafts.delete(uid); return true; }
    return false;
  }
  async function regenerate(uid: number, id: string): Promise<boolean> {
    const draft = drafts.get(uid);
    if (!draft || draft.id !== id || active.has(uid) || publishing.has(uid)) return false;
    if (draft.hash && (await deps.load())?.hash!==draft.hash) return false;
    drafts.delete(uid); await start(uid,draft.hash); return true;
  }
  return { start, approve, cancel, regenerate };
}

export function vocabCardKeyboard() { return Markup.inlineKeyboard([[Markup.button.callback("Карточка слов", CB_VOCAB_CARD)]]); }
/** Removed capture interfaces stay inert for index.ts compatibility. */
export function isAwaitingVocabTextCapture(_uid: number): boolean { return false; }
export function registerAwaitingVocabThemeCapture(_bot: Telegraf, _prisma: PrismaClient, _env: EnvShape, _aiKeys: AiEnvKeys): void {}
export function registerAwaitingVocabBgPromptCapture(_bot: Telegraf, _prisma: PrismaClient, _env: EnvShape): void {}
export async function startVocabCardFlowMdTheme(ctx: Context): Promise<void> { await ctx.reply("Нажмите «Карточка слов» или /draft_vocab. Словари MD больше не используются.", vocabCardKeyboard()); }

export function registerVocabRenderer(bot: Telegraf, prisma: PrismaClient, env: EnvShape, _aiKeys: AiEnvKeys): void {
  const flow = createSubscriptionVocabFlow(bot, env);
  onVocabularyReady(bot,flow.start);
  async function allowed(ctx: Context): Promise<number | null> {
    if (ctx.chat?.type !== "private" || !ctx.from?.id) { if (ctx.callbackQuery) await ctx.answerCbQuery("Только в личке").catch(() => {}); return null; }
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return null;
    if (ctx.callbackQuery) await ctx.answerCbQuery().catch(() => {});
    return ctx.from.id;
  }
  const start = async (ctx: Context) => { const uid = await allowed(ctx); if (!uid) return; clearAwaitingAnnounceBrief(uid); void flow.start(uid).catch(() => {}); };
  bot.action(CB_VOCAB_CARD, start);
  bot.action("pf_vocab_create", start);
  bot.command("draft_vocab", start);
  bot.action(/^pf_vocab_(ok|cancel|regen):([0-9a-f-]{36})$/, async ctx => {
    const uid = await allowed(ctx); if (!uid) return;
    const [, action, id] = ctx.match;
    try {
      const valid = action === "ok" ? await flow.approve(uid, id!) : action === "regen" ? await flow.regenerate(uid, id!) : flow.cancel(uid, id!);
      if (!valid) await ctx.reply("Это превью устарело. Нажмите «Карточка слов», чтобы создать новое.");
      else if (action === "cancel") await ctx.reply("Создание и публикация карточки отменены.");
    } catch { await ctx.reply("Не удалось подтвердить отправку. Автоматического повтора нет; проверьте канал и чаты перед новой публикацией."); }
  });
  bot.action(/^pf_vocab_(ok|bg|intro|theme|cancel|upload_md)$/, async ctx => {
    if (await allowed(ctx)) await ctx.reply("Старая карточка или меню больше не действуют. Нажмите «Карточка слов» для нового формата.", vocabCardKeyboard());
  });
  for (const command of ["vocab_topics", "vocab_reindex", "vocab_bg_prompt", "vocab_bg_prompt_begin", "vocab_bg_prompt_reset", "vocab_intro_prompt", "vocab_intro_prompt_begin", "vocab_intro_prompt_reset", "vocab_intro_set"]) {
    bot.command(command, async ctx => { if (await allowed(ctx)) await ctx.reply("Старые настройки карточек заменены. Новый фон и лексику создаёт Codex по подписке, по статье и семи вопросам к встрече.", vocabCardKeyboard()); });
  }
}
