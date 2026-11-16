/** Offline operator preview: existing AI photo + exact club logo through HTML. */
import fs from "node:fs/promises";
import path from "node:path";
import { renderAiAnnouncePhoto } from "../src/modules/preflightPoster/renderAiAnnouncePhoto.js";

const [input, output] = process.argv.slice(2);
if (!input || !output || !output.endsWith(".png")) {
  throw new Error("Usage: tsx scripts/render-ai-announce-preview.ts INPUT_PHOTO OUTPUT.png");
}
const photo = await fs.readFile(path.resolve(input));
const rendered = await renderAiAnnouncePhoto(photo);
if (!rendered.ok) throw new Error(rendered.error);
await fs.mkdir(path.dirname(path.resolve(output)), { recursive: true });
await fs.writeFile(path.resolve(output), rendered.png);
await fs.writeFile(path.resolve(output).replace(/\.png$/, ".html"), rendered.html);
await fs.writeFile(path.resolve(output).replace(/\.png$/, ".metadata.json"), JSON.stringify({ canvas: { width: 1080, height: 1350 }, logo: rendered.logo }, null, 2));
console.log("Offline HTML logo preview saved:", path.resolve(output));
