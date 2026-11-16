/**
 * Реальный вызов Polza Media: правка шаблона анонса (image + prompt).
 * Требует POLZA_API_KEY в корневом .env
 */
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  buildLessonAnnounceEditPrompt,
  editLessonAnnounceTemplateWithPolza,
  resolvePolzaImageModel,
} from "../src/llm/lessonPosterImage.ts";
import type { AiEnvKeys } from "../src/llm/keys.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

function aiKeysFromProcess(): AiEnvKeys {
  return {
    openaiApiKey: process.env.OPENAI_API_KEY?.trim() ?? "",
    polzaApiKey: process.env.POLZA_API_KEY?.trim() ?? "",
    chatModel: process.env.LLM_CHAT_MODEL?.trim() || null,
    imageModel: process.env.LLM_IMAGE_MODEL?.trim() || null,
  };
}

async function samplePng(): Promise<Buffer> {
  const r = await fetch(
    "https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png",
  );
  assert.ok(r.ok, `скачивание тестового PNG: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

async function main(): Promise<void> {
  const hint = buildLessonAnnounceEditPrompt("время 20:00");
  assert.ok(hint.includes("20:00"), "промт правки должен включать инструкцию");

  const k = aiKeysFromProcess();
  if (!k.polzaApiKey) {
    console.log("lesson-announce-image:selftest: SKIP (нет POLZA_API_KEY)");
    return;
  }

  const model = resolvePolzaImageModel(k);
  const buf = await samplePng();
  const out = await editLessonAnnounceTemplateWithPolza(
    k.polzaApiKey,
    model,
    "Keep layout and content; only slightly increase brightness if needed.",
    buf,
    "image/png",
  );

  if (!out.ok) {
    const err = out.error ?? "";
    if (/safety|blocked|filter/i.test(err)) {
      console.warn("lesson-announce-image:selftest: SKIP (Polza safety/filter):", err);
      return;
    }
    console.error("lesson-announce-image:selftest FAIL:", out.error);
    process.exit(1);
  }
  assert.ok(out.buffer.length > 400, "результат слишком мал");
  console.log(`lesson-announce-image:selftest: OK (model=${model}, bytes=${out.buffer.length})`);
}

void main();
