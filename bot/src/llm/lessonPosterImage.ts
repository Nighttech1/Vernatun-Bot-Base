/**
 * Часть 13 (анонсы): картинка-постер занятия.
 * — При POLZA_API_KEY: Nano Banana (Media API) — `google/gemini-2.5-flash-image`, соотношение 9:16.
 * — Иначе при одном OPENAI_API_KEY: DALL·E 3.
 */

import sharp from "sharp";
import { ANNOUNCE_FONT_FILE } from "../modules/shared/announceFont.js";
import type { AiEnvKeys } from "./keys.js";

const OPENAI_IMAGES_URL = "https://api.openai.com/v1/images/generations";
const POLZA_MEDIA_CREATE = "https://polza.ai/api/v1/media";
const POLZA_MEDIA_STATUS = (id: string) =>
  `https://polza.ai/api/v1/media/${encodeURIComponent(id)}`;

/** Nano Banana в Polza (документация: «Nano Banana»). */
export const POLZA_NANO_BANANA_MODEL = "google/gemini-2.5-flash-image";

/** DALL·E 3: общий лимит промта. */
const DALLE3_PROMPT_MAX = 4000;
/** Nano Banana: до ~20k символов; запас под служебный блок. */
const NANO_BANANA_PROMPT_MAX = 19_500;

/** Макс. длина пользовательского блока (после trim), чтобы влезть в лимит вместе со STYLE_*. */
export const MAX_USER_BLOCK_OPENAI = 3000;
export const MAX_USER_BLOCK_POLZA = 16_000;

const POLZA_POLL_MS = 4000;
/** Общее ожидание poll completed (создание + генерация). */
const POLZA_MAX_WAIT_MS = 240_000;
/** HTTP таймаут POST /media (создание задачи). */
const POLZA_CREATE_TIMEOUT_MS = 180_000;
/** HTTP таймаут GET статуса. */
const POLZA_STATUS_TIMEOUT_MS = 60_000;
/** Повторы при обрыве/таймауте создания задачи. */
const POLZA_CREATE_ATTEMPTS = 3;

const STYLE_BLOCK = `Vertical announcement poster for the Armenian culture club "Vernatun" (Вернатун).
LOCKED VISUAL DESIGN — keep identical every time: warm ivory/cream paper texture, thin double gold frame line, subtle olive-branch corner ornaments, soft vignette, elegant but friendly. No photographs, no human faces, no random logos.
Generate the background only. Leave the central area quiet for the offline Glanz typesetter. Do not draw any letters, numbers, logos or words. The text below is context for the theme.

---USER TEXT---
`;

const STYLE_TAIL = `
---END---
No watermarks. No extra promotional phrases beyond the user text.`;

/** Промт для правки шаблона анонса (время/место на уже готовой картинке). */
const EDIT_TEMPLATE_PREFIX = `You are editing an announcement image for the Armenian culture club "Vernatun" (Вернатун).
Use Glanz by Vasily Shishkin for newly edited Cyrillic or Latin lettering and Noto Sans Armenian for Armenian. Keep the same overall layout, colors, decorations and all text that the admin did NOT ask to change.
Apply ONLY the following edits (typically updating meeting time and/or place on the schedule). Do not add watermarks or new logos.

Admin instructions:
`;

export function buildLessonAnnounceEditPrompt(instruction: string): string {
  return `${EDIT_TEMPLATE_PREFIX}${instruction.trim()}`;
}

export function buildLessonPosterPrompt(userLessonText: string, maxUserBlock = MAX_USER_BLOCK_OPENAI): string {
  const block = userLessonText.trim().slice(0, maxUserBlock);
  return `${STYLE_BLOCK}${block}${STYLE_TAIL}`;
}

export type LessonPosterImageResult =
  | { ok: true; buffer: Buffer }
  | { ok: false; error: string };

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs);
  return fetch(url, { ...init, signal });
}

function isFetchTimeoutError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { name?: string; message?: string; code?: string };
  const name = String(err.name ?? "");
  const msg = String(err.message ?? "").toLowerCase();
  return (
    name === "TimeoutError" ||
    name === "AbortError" ||
    err.code === "ABORT_ERR" ||
    msg.includes("aborted due to timeout") ||
    msg.includes("the operation was aborted")
  );
}

function formatFetchTimeoutError(where: string, timeoutMs: number): string {
  const sec = Math.round(timeoutMs / 1000);
  return `Polza Media: нет ответа за ${sec} с (${where}). Сеть или очередь Polza перегружены — нажмите «Создать картинку» ещё раз.`;
}

async function downloadImageBuffer(url: string): Promise<LessonPosterImageResult> {
  let imgRes: Response;
  try {
    imgRes = await fetchWithTimeout(url, {}, 60_000);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `Таймаут или сбой загрузки PNG: ${msg}` };
  }
  if (!imgRes.ok) {
    return { ok: false, error: `Не удалось скачать PNG: HTTP ${imgRes.status}` };
  }
  const buf = Buffer.from(await imgRes.arrayBuffer());
  if (buf.length < 100) {
    return { ok: false, error: "Скачанный файл слишком мал — похоже на ошибку." };
  }
  return { ok: true, buffer: buf };
}

type PolzaMediaStatus = {
  status?: string;
  id?: string;
  data?: unknown;
  error?: { code?: string; message?: string };
};

/** Разбор ответа Polza: в доке — data.url, на практике бывают массивы, вложенность, base64. */
function decodePolzaBase64Image(b64: string): LessonPosterImageResult {
  const clean = b64.replace(/^data:image\/\w+;base64,/i, "").trim();
  try {
    const buf = Buffer.from(clean, "base64");
    if (buf.length < 100) {
      return { ok: false, error: "Polza: в ответе base64, но данные слишком короткие." };
    }
    return { ok: true, buffer: buf };
  } catch {
    return { ok: false, error: "Polza: не удалось разобрать base64 изображения." };
  }
}

const SKIP_URL_WALK_KEYS = new Set([
  "usage",
  "error",
  "warnings",
  "model",
  "object",
  "id",
  "status",
  "created",
  "completed_at",
  "reasoning_summary",
  "content",
]);

/** Любой https-URL (CDN Polza часто без .png в пути). */
function collectHttpsUrlsFromTree(node: unknown, out: string[], depth = 0): void {
  if (depth > 14 || node == null) return;
  if (typeof node === "string") {
    const t = node.trim();
    if (/^https?:\/\//i.test(t) && t.length > 12) out.push(t);
    return;
  }
  if (Array.isArray(node)) {
    for (const x of node) collectHttpsUrlsFromTree(x, out, depth + 1);
    return;
  }
  if (typeof node === "object") {
    const o = node as Record<string, unknown>;
    const tryKeys = ["url", "image_url", "file_url", "uri", "href", "signed_url", "signedUrl", "cdn_url"] as const;
    for (const k of tryKeys) {
      const v = o[k];
      if (typeof v === "string" && /^https?:\/\//i.test(v.trim())) out.push(v.trim());
    }
    if (o.type === "url" && typeof o.data === "string" && /^https?:\/\//i.test(o.data.trim())) {
      out.push(o.data.trim());
    }
    for (const k of Object.keys(o)) {
      if (SKIP_URL_WALK_KEYS.has(k)) continue;
      collectHttpsUrlsFromTree(o[k], out, depth + 1);
    }
  }
}

function tryDecodeBase64Fields(data: unknown): LessonPosterImageResult | null {
  if (data == null || typeof data !== "object") return null;
  const stack: unknown[] = [data];
  let seen = 0;
  while (stack.length && seen < 80) {
    const cur = stack.pop();
    seen++;
    if (cur == null) continue;
    if (typeof cur === "object" && !Array.isArray(cur)) {
      const o = cur as Record<string, unknown>;
      for (const key of ["b64_json", "base64"] as const) {
        const v = o[key];
        if (typeof v === "string" && v.length > 80) {
          const r = decodePolzaBase64Image(v);
          if (r.ok) return r;
        }
      }
      const inline = o.inline_data ?? o.inlineData;
      if (inline && typeof inline === "object") {
        const id = inline as Record<string, unknown>;
        if (typeof id.data === "string" && id.data.length > 80) {
          const r = decodePolzaBase64Image(id.data);
          if (r.ok) return r;
        }
      }
      for (const k of Object.keys(o)) stack.push(o[k]);
    } else if (Array.isArray(cur)) {
      for (const x of cur) stack.push(x);
    }
  }
  return null;
}

/**
 * Completed у Polza: ищем URL в data (в т.ч. вложенно), base64, Gemini inline_data.
 */
async function handlePolzaCompletedResponse(payload: unknown): Promise<LessonPosterImageResult> {
  if (payload === null || typeof payload !== "object") {
    return { ok: false, error: "Polza: пустой ответ при completed." };
  }
  const root = payload as Record<string, unknown>;
  const data = root.data;

  if (typeof data === "string" && /^https?:\/\//i.test(data.trim())) {
    return downloadImageBuffer(data.trim());
  }

  const b64First = tryDecodeBase64Fields(data);
  if (b64First?.ok) return b64First;

  const urls: string[] = [];
  collectHttpsUrlsFromTree(data, urls);
  if (urls.length === 0) {
    for (const key of ["result", "output", "outputs"] as const) {
      collectHttpsUrlsFromTree(root[key], urls);
    }
  }
  const seen = new Set<string>();
  for (const u of urls) {
    if (seen.has(u)) continue;
    seen.add(u);
    const dl = await downloadImageBuffer(u);
    if (dl.ok) return dl;
  }

  const b64Second = tryDecodeBase64Fields(data);
  if (b64Second?.ok) return b64Second;

  const preview = JSON.stringify(payload).slice(0, 900);
  return {
    ok: false,
    error: `Polza: completed, но картинку не извлекли (нет рабочего URL/base64). Фрагмент ответа: ${preview}`,
  };
}

function dataUriFromBuffer(buf: Buffer, mime: string): string {
  const m = mime.trim().toLowerCase() || "image/jpeg";
  const b64 = buf.toString("base64");
  if (m.includes("png")) return `data:image/png;base64,${b64}`;
  if (m.includes("webp")) return `data:image/webp;base64,${b64}`;
  return `data:image/jpeg;base64,${b64}`;
}

/** Модель Polza Media из ключей или Nano Banana по умолчанию. */
export function resolvePolzaImageModel(keys: AiEnvKeys): string {
  const m = keys.imageModel?.trim();
  return m && m.length > 0 ? m : POLZA_NANO_BANANA_MODEL;
}

/** Модель OpenAI Images из ключей или dall-e-3. */
export function resolveOpenaiImageModel(keys: AiEnvKeys): string {
  const m = keys.imageModel?.trim();
  return m && m.length > 0 ? m : "dall-e-3";
}

/**
 * Polza Media: создание задачи и ожидание результата (общий конвейер).
 */
async function runPolzaMediaJob(
  polzaApiKey: string,
  model: string,
  input: Record<string, unknown>,
): Promise<LessonPosterImageResult> {
  let lastTimeoutMsg = formatFetchTimeoutError("создание задачи", POLZA_CREATE_TIMEOUT_MS);

  for (let attempt = 1; attempt <= POLZA_CREATE_ATTEMPTS; attempt++) {
    let res: Response;
    try {
      res = await fetchWithTimeout(
        POLZA_MEDIA_CREATE,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${polzaApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            input,
          }),
        },
        POLZA_CREATE_TIMEOUT_MS,
      );
    } catch (e) {
      if (isFetchTimeoutError(e)) {
        lastTimeoutMsg = formatFetchTimeoutError(
          `создание задачи, попытка ${attempt}/${POLZA_CREATE_ATTEMPTS}`,
          POLZA_CREATE_TIMEOUT_MS,
        );
        console.warn(`[polza] media create timeout attempt ${attempt}/${POLZA_CREATE_ATTEMPTS}`);
        if (attempt < POLZA_CREATE_ATTEMPTS) {
          await sleep(2500 * attempt);
          continue;
        }
        return { ok: false, error: lastTimeoutMsg };
      }
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: `Polza Media: сбой запроса — ${msg}` };
    }

    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      return { ok: false, error: `Polza Media: не JSON (HTTP ${res.status}): ${text.slice(0, 200)}` };
    }

    if (!res.ok) {
      const errMsg =
        typeof data === "object" && data !== null && "error" in data
          ? JSON.stringify((data as { error: unknown }).error)
          : text.slice(0, 400);
      /** 429/5xx — имеет смысл повторить. */
      if ((res.status === 429 || res.status >= 500) && attempt < POLZA_CREATE_ATTEMPTS) {
        console.warn(`[polza] media create HTTP ${res.status}, retry ${attempt}/${POLZA_CREATE_ATTEMPTS}`);
        await sleep(2500 * attempt);
        continue;
      }
      return { ok: false, error: `Polza Media HTTP ${res.status}: ${errMsg}` };
    }

    const obj = data as PolzaMediaStatus;

    if (obj.status === "failed") {
      const m = obj.error?.message ?? JSON.stringify(obj.error ?? data);
      return { ok: false, error: `Polza Media: ${m}` };
    }

    if (obj.status === "completed") {
      return handlePolzaCompletedResponse(data);
    }

    if (typeof obj.id !== "string" || !obj.id.length) {
      return { ok: false, error: `Polza Media: неожиданный ответ: ${text.slice(0, 400)}` };
    }

    return polzaPollUntilImageUrl(polzaApiKey, obj.id);
  }

  return { ok: false, error: lastTimeoutMsg };
}

async function polzaPollUntilImageUrl(apiKey: string, mediaId: string): Promise<LessonPosterImageResult> {
  const deadline = Date.now() + POLZA_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(POLZA_POLL_MS);
    let res: Response;
    try {
      res = await fetchWithTimeout(
        POLZA_MEDIA_STATUS(mediaId),
        { headers: { Authorization: `Bearer ${apiKey}` } },
        POLZA_STATUS_TIMEOUT_MS,
      );
    } catch (e) {
      if (isFetchTimeoutError(e)) {
        console.warn(`[polza] media status timeout id=${mediaId}, continue polling`);
        continue;
      }
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: `Polza media: сбой статуса — ${msg}` };
    }
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      return { ok: false, error: `Polza media: не JSON (HTTP ${res.status}): ${text.slice(0, 200)}` };
    }
    const o = data as PolzaMediaStatus;
    if (o.status === "failed") {
      const m = o.error?.message ?? JSON.stringify(o.error ?? data);
      return { ok: false, error: `Polza: генерация не удалась — ${m}` };
    }
    if (o.status === "completed") {
      return handlePolzaCompletedResponse(data);
    }
  }
  return { ok: false, error: "Polza: таймаут ожидания картинки (4 мин). Попробуйте ещё раз." };
}

async function generateViaOpenAI(
  openaiApiKey: string,
  imageModel: string,
  prompt: string,
): Promise<LessonPosterImageResult> {
  const res = await fetch(OPENAI_IMAGES_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${openaiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: imageModel,
      prompt,
      n: 1,
      size: "1024x1792",
      response_format: "url",
      quality: "standard",
    }),
  });

  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: `OpenAI Images: не JSON (HTTP ${res.status}): ${text.slice(0, 200)}` };
  }

  if (!res.ok) {
    const errMsg =
      typeof data === "object" && data !== null && "error" in data
        ? JSON.stringify((data as { error: unknown }).error)
        : text.slice(0, 400);
    return { ok: false, error: `OpenAI Images HTTP ${res.status}: ${errMsg}` };
  }

  const url =
    typeof data === "object" &&
    data !== null &&
    Array.isArray((data as { data?: unknown }).data) &&
    typeof (data as { data: Array<{ url?: string }> }).data[0]?.url === "string"
      ? (data as { data: Array<{ url: string }> }).data[0]!.url
      : null;

  if (!url) {
    return { ok: false, error: "OpenAI Images: в ответе нет url картинки." };
  }
  return downloadImageBuffer(url);
}

/**
 * Polza: генерация «с нуля» (промт + опционально соотношение сторон).
 */
export type PolzaImageAspectRatio = "9:16" | "4:5" | "1:1" | "16:9" | "3:4";

async function generateViaPolzaNanoBanana(
  polzaApiKey: string,
  model: string,
  prompt: string,
  aspectRatio: PolzaImageAspectRatio = "9:16",
): Promise<LessonPosterImageResult> {
  if (prompt.length > NANO_BANANA_PROMPT_MAX) {
    return {
      ok: false,
      error: `Промт слишком длинный для Polza Media (${prompt.length} > ${NANO_BANANA_PROMPT_MAX}). Сократите текст.`,
    };
  }

  return runPolzaMediaJob(polzaApiKey, model, {
    prompt,
    aspect_ratio: aspectRatio,
    output_format: "png",
  });
}

/**
 * Правка сохранённого шаблона анонса через Polza Media (входное изображение + инструкция).
 * Нужна модель с поддержкой `images` в input (см. документацию Polza).
 */
export async function editLessonAnnounceTemplateWithPolza(
  polzaApiKey: string,
  model: string,
  instruction: string,
  templateImage: Buffer,
  templateMime: string,
): Promise<LessonPosterImageResult> {
  const instr = instruction.trim();
  if (!instr) {
    return { ok: false, error: "Пустая инструкция: опишите, что поменять (время, место и т.д.)." };
  }
  if (templateImage.length < 32) {
    return { ok: false, error: "Шаблон картинки пустой или повреждён — загрузите снова: /lesson_announce_base_image" };
  }
  const prompt = buildLessonAnnounceEditPrompt(instr);
  if (prompt.length > NANO_BANANA_PROMPT_MAX) {
    return { ok: false, error: "Инструкция слишком длинная — сократите." };
  }
  return runPolzaMediaJob(polzaApiKey, model, {
    prompt,
    output_format: "png",
    images: [{ type: "base64", data: dataUriFromBuffer(templateImage, templateMime) }],
  });
}

async function typesetLesson(result: LessonPosterImageResult, copy: string): Promise<LessonPosterImageResult> {
  if (!result.ok) return result;
  try {
    const bg = await sharp(result.buffer).rotate().png().toBuffer();
    const { width, height } = await sharp(bg).metadata();
    if (!width || !height) throw Error("image dimensions");
    const escaped = copy.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const body = await sharp({text: {
      text: `<span foreground="#211d19">${escaped}</span>`,
      font: "Glanz, Noto Sans Armenian " + Math.round(width / 15),
      fontfile: ANNOUNCE_FONT_FILE,
      width: Math.round(width * .80), height: Math.round(height * .72), align: "centre", rgba: true,
    }}).png().toBuffer();
    return {ok:true, buffer:await sharp(bg).composite([{input:body,gravity:"center"}]).png().toBuffer()};
  } catch {
    return {ok:false,error:"Не удалось набрать текст занятия шрифтом Glanz."};
  }
}

/**
 * Генерация PNG: при наличии POLZA_API_KEY — всегда Nano Banana (тот же ключ, что для чата через Polza);
 * иначе OpenAI DALL·E 3 (если задан только OPENAI_API_KEY).
 */
export async function generateLessonPosterImage(
  keys: AiEnvKeys,
  userLessonText: string,
): Promise<LessonPosterImageResult> {
  const trimmed = userLessonText.trim();
  if (!trimmed) {
    return { ok: false, error: "Пустой текст: опишите расписание, тему и описание занятия." };
  }

  if (keys.polzaApiKey) {
    const prompt = buildLessonPosterPrompt(trimmed, MAX_USER_BLOCK_POLZA);
    if (prompt.length > NANO_BANANA_PROMPT_MAX) {
      return {
        ok: false,
        error: `Промт слишком длинный (${prompt.length} > ${NANO_BANANA_PROMPT_MAX}). Сократите текст.`,
      };
    }
    return typesetLesson(await generateViaPolzaNanoBanana(keys.polzaApiKey, resolvePolzaImageModel(keys), prompt), trimmed);
  }

  if (keys.openaiApiKey) {
    const prompt = buildLessonPosterPrompt(trimmed, MAX_USER_BLOCK_OPENAI);
    if (prompt.length > DALLE3_PROMPT_MAX) {
      return { ok: false, error: `Промт слишком длинный (${prompt.length} > ${DALLE3_PROMPT_MAX}). Сократите текст.` };
    }
    return typesetLesson(await generateViaOpenAI(keys.openaiApiKey, resolveOpenaiImageModel(keys), prompt), trimmed);
  }

  return { ok: false, error: "Нет ключа: задайте OPENAI_API_KEY или POLZA_API_KEY в .env." };
}

export type FreeformImageOpts = {
  /** Polza Media aspect_ratio. По умолчанию 9:16 (постер урока); карточки слов — 4:5. */
  aspectRatio?: PolzaImageAspectRatio;
};

/**
 * Свободная генерация изображения по пользовательскому промту (без встроенного STYLE_BLOCK).
 * Нужна для модулей, где админ сам задаёт визуальный стиль (например шаблоны анонсов).
 */
export async function generateFreeformImageByPrompt(
  keys: AiEnvKeys,
  prompt: string,
  opts?: FreeformImageOpts,
): Promise<LessonPosterImageResult> {
  const trimmed = prompt.trim();
  if (!trimmed) {
    return { ok: false, error: "Промт пустой — опишите, какой фон нужно сгенерировать." };
  }
  const aspectRatio = opts?.aspectRatio ?? "9:16";
  if (keys.polzaApiKey) {
    return generateViaPolzaNanoBanana(
      keys.polzaApiKey,
      resolvePolzaImageModel(keys),
      trimmed,
      aspectRatio,
    );
  }
  if (keys.openaiApiKey) {
    return generateViaOpenAI(keys.openaiApiKey, resolveOpenaiImageModel(keys), trimmed);
  }
  return { ok: false, error: "Нет ключа: задайте OPENAI_API_KEY или POLZA_API_KEY в .env." };
}
