import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { Telegram } from "telegraf";
import { announce } from "../src/content/articleAnnouncements.js";

test("checks the live bytes, sends once, edits changes and freezes an ambiguous new send", async () => {
  let receipt: Record<string, unknown> | null = null;
  const repo = {
    findUnique: async () => receipt,
    create: async ({data}: {data: Record<string,unknown>}) => { receipt = {...data, updatedAt:new Date()}; },
    update: async ({data}: {data: Record<string,unknown>}) => { receipt = {...receipt,...data,updatedAt:new Date()}; },
    updateMany: async ({data}: {data: Record<string,unknown>}) => { receipt = {...receipt,...data}; return {count:1}; },
    delete: async () => { receipt = null; },
  };
  let sent = 0, edits = 0, fail = false;
  const telegram = {
    sendMessage: async () => { ++sent; if (fail) throw Error("response lost"); return {message_id:7}; },
    editMessageText: async () => { ++edits; },
  } as unknown as Telegram;
  const prisma = {articleAnnouncement:repo} as unknown as PrismaClient;
  const bytes = Buffer.from("page");
  const sha = (b:Buffer) => createHash("sha256").update(b).digest("hex");
  const item = {telegram:true,slug:"primer",url:"https://vernatunspeakclub.com/articles/primer",title:"Пример",teaser:"Описание",pageSha256:sha(bytes)};
  const run = (load = async () => bytes) => announce(prisma, telegram, "@example", item, load);
  await run(async()=>Buffer.from("old"));
  assert.equal(sent,0);
  await run(); await run();
  assert.equal(sent,1);
  const next = Buffer.from("new"); item.pageSha256 = sha(next);
  await run(async()=>next);
  assert.equal(edits,1);
  receipt = null; fail = true;
  await assert.rejects(run(async()=>next)); await run(async()=>next);
  assert.equal(sent,2); assert.equal((receipt as {state:string}|null)?.state,"uncertain");
});
