import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { DATA_DIR } from "../modules/shared/paths.js";

type SeenJoin = { joinedAt: number; updatedAt: number; status: "claimed" | "sent" | "failed" };
type WelcomeState = {
  version: 1; corpus: string; remaining: number[]; lastPhrase: string | null; seen: Record<string, SeenJoin>;
};

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/** One process serializes claims; saved claims also survive an ordinary bot restart. */
export class WelcomeStateStore {
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly file = path.join(DATA_DIR, "new-member-welcome-state.json"),
    private readonly randomIndex: (maximum: number) => number = randomInt,
    private readonly now: () => number = Date.now,
  ) {}

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await action(); } finally { release(); }
  }

  private async load(): Promise<WelcomeState> {
    try {
      const stat = await fs.lstat(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2_000_000) throw new Error("Invalid welcome state file");
      const state = JSON.parse(await fs.readFile(this.file, "utf8")) as WelcomeState;
      if (state.version !== 1 || typeof state.corpus !== "string" || !Array.isArray(state.remaining) ||
          state.remaining.some(index => !Number.isInteger(index) || index < 0) ||
          (state.lastPhrase !== null && typeof state.lastPhrase !== "string") ||
          !state.seen || typeof state.seen !== "object" || Array.isArray(state.seen) ||
          Object.values(state.seen).some(join => !Number.isFinite(join.joinedAt) || !Number.isFinite(join.updatedAt) || !["claimed", "sent", "failed"].includes(join.status))) {
        throw new Error("Invalid welcome state");
      }
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { version: 1, corpus: "", remaining: [], lastPhrase: null, seen: {} };
    }
  }

  private async save(state: WelcomeState): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o750 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(state), { flag: "wx", mode: 0o640 });
    await fs.rename(temporary, this.file);
  }

  async claim(chatId: number, userId: number, joinedAt: number, phrases: string[] | null): Promise<{ phrase: string | null } | null> {
    return this.exclusive(async () => {
      const state = await this.load();
      const key = `${chatId}:${userId}`;
      const previous = state.seen[key];
      // Service-message and chat_member updates for the same join may arrive a
      // few seconds apart. Replayed older updates must not welcome someone twice.
      if (previous && joinedAt <= previous.joinedAt + 60) return null;
      let phrase: string | null = null;
      if (phrases?.length) {
        const corpus = hash(JSON.stringify(phrases));
        if (state.corpus !== corpus || state.remaining.some(index => index >= phrases.length)) {
          state.corpus = corpus;
          state.remaining = [];
        }
        if (!state.remaining.length) {
          state.remaining = phrases.map((_, index) => index);
          for (let index = state.remaining.length - 1; index > 0; index--) {
            const other = this.randomIndex(index + 1);
            if (!Number.isInteger(other) || other < 0 || other > index) throw new Error("Invalid welcome shuffle");
            [state.remaining[index], state.remaining[other]] = [state.remaining[other]!, state.remaining[index]!];
          }
          if (state.remaining.length > 1 && hash(phrases[state.remaining[0]!]!) === state.lastPhrase) {
            [state.remaining[0], state.remaining[1]] = [state.remaining[1]!, state.remaining[0]!];
          }
        }
        phrase = phrases[state.remaining.shift()!]!;
        state.lastPhrase = hash(phrase);
      }
      const now = this.now();
      state.seen[key] = { joinedAt, updatedAt: now, status: "claimed" };
      const records = Object.entries(state.seen).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 5000);
      state.seen = Object.fromEntries(records);
      // Save before transmission: an ambiguous network failure cannot cause an
      // automatic duplicate greeting when Telegram repeats the update.
      await this.save(state);
      return { phrase };
    });
  }

  async finish(chatId: number, userId: number, joinedAt: number, sent: boolean): Promise<void> {
    await this.exclusive(async () => {
      const state = await this.load();
      const join = state.seen[`${chatId}:${userId}`];
      if (join?.joinedAt !== joinedAt) return;
      join.status = sent ? "sent" : "failed";
      join.updatedAt = this.now();
      await this.save(state);
    });
  }
}
