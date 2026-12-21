import assert from "node:assert/strict";
import { test } from "node:test";
import { startArticleAnnouncements } from "../src/content/articleAnnouncements.js";

test("the independent site feed cannot start polling or send a Telegram teaser", async () => {
  let touches=0;
  const blocked=new Proxy({}, {get(){ touches++; throw Error("unexpected access"); }});
  const original=globalThis.fetch;
  globalThis.fetch=async()=>{ touches++; throw Error("unexpected site fetch"); };
  try {
    assert.equal(startArticleAnnouncements(blocked as never,blocked as never,"@example"),undefined);
    await Promise.resolve();
    assert.equal(touches,0);
  } finally { globalThis.fetch=original; }
});
