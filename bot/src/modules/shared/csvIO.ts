import fs from "node:fs/promises";

export type CsvRow = Record<string, string>;

/** Простой CSV с кавычками для полей с запятыми. */
export function parseCsv(text: string): { headers: string[]; rows: CsvRow[] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
        continue;
      }
      if (ch === "," && !inQuotes) {
        out.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    out.push(cur);
    return out;
  };

  const headers = parseLine(lines[0]!).map((h) => h.trim());
  const rows: CsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = parseLine(lines[i]!);
    const row: CsvRow = {};
    for (let c = 0; c < headers.length; c++) {
      row[headers[c]!] = (cells[c] ?? "").trim();
    }
    rows.push(row);
  }
  return { headers, rows };
}

function escapeCell(v: string): string {
  if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

export async function writeCsv(filePath: string, headers: string[], rows: CsvRow[]): Promise<void> {
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCell(row[h] ?? "")).join(","));
  }
  const body = `${lines.join("\n")}\n`;
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, body, "utf-8");
  try {
    await fs.rename(tmp, filePath);
  } catch {
    await fs.unlink(filePath).catch(() => {});
    await fs.rename(tmp, filePath);
  }
}

export async function readCsvFile(filePath: string): Promise<{ headers: string[]; rows: CsvRow[] }> {
  const raw = await fs.readFile(filePath, "utf-8");
  return parseCsv(raw);
}
