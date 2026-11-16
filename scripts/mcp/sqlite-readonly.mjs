#!/usr/bin/env node
/**
 * Read-only SQLite MCP (Cursor stdio / Content-Length).
 *
 * Opens data/app.sqlite (or --dsn / SQLITE_PATH) with node:sqlite { readOnly: true }.
 * Tools: execute_sql, search_objects. SELECT / PRAGMA / EXPLAIN / WITH only.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const defaultDb = path.join(root, 'data', 'app.sqlite');

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return '';
}

const dsn = (argValue('--dsn') || process.env.SQLITE_PATH || defaultDb).trim();
const MAX_ROWS = Number(process.env.MAX_ROWS || 1000);

if (!fs.existsSync(dsn)) {
  process.stderr.write(
    `sqlite-readonly: database not found: ${dsn}\nSet SQLITE_PATH or create data/app.sqlite when the project has a DB.\n`,
  );
}

let db;
try {
  db = new DatabaseSync(dsn, { readOnly: true });
  db.exec('PRAGMA query_only = ON');
} catch (e) {
  process.stderr.write(`sqlite-readonly: open failed: ${e}\n`);
}

process.stderr.write(`sqlite-readonly ready (read-only) dsn=${dsn}\n`);

const WRITE_RE =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|REINDEX|INTO|GRANT|REVOKE)\b/i;

function stripSqlComments(sql) {
  return String(sql)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
}

function isReadOnlySql(sql) {
  const s = stripSqlComments(sql);
  if (!s) return false;
  const first = s.split(/\s+/)[0].toUpperCase();
  if (!['SELECT', 'PRAGMA', 'EXPLAIN', 'WITH', 'VALUES'].includes(first)) return false;
  if (first === 'PRAGMA') return true;
  return !WRITE_RE.test(s);
}

function send(msg) {
  const json = JSON.stringify(msg);
  const buf = Buffer.from(json, 'utf8');
  process.stdout.write(`Content-Length: ${buf.length}\r\n\r\n`);
  process.stdout.write(buf);
}

function textResult(id, text, isError = false) {
  send({
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text }], isError },
  });
}

function executeSql(sql) {
  if (!db) throw new Error('database is not open');
  if (!isReadOnlySql(sql)) {
    throw new Error('Read-only MCP: only SELECT / PRAGMA / EXPLAIN / WITH are allowed');
  }
  const stmt = db.prepare(sql);
  const rows = stmt.all();
  const truncated = rows.length > MAX_ROWS;
  const sliced = truncated ? rows.slice(0, MAX_ROWS) : rows;
  const columns = sliced.length ? Object.keys(sliced[0]) : [];
  const summary = truncated
    ? `truncated to ${MAX_ROWS} rows`
    : `${sliced.length} rows`;
  return `${summary}\n${JSON.stringify({ columns, rows: sliced })}`;
}

function searchObjects(table) {
  if (!db) throw new Error('database is not open');
  if (table) {
    const cols = db
      .prepare(`PRAGMA table_info(${quoteIdent(table)})`)
      .all();
    const idx = db.prepare(`PRAGMA index_list(${quoteIdent(table)})`).all();
    let n = 0;
    try {
      const c = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get();
      n = c?.n ?? 0;
    } catch {
      n = -1;
    }
    return JSON.stringify({ table, rowCount: n, columns: cols, indexes: idx }, null, 2);
  }
  const tables = db
    .prepare(
      "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const out = tables.map((t) => {
    let rowCount = null;
    try {
      rowCount = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(t.name)}`).get()?.n ?? null;
    } catch {
      rowCount = null;
    }
    return { name: t.name, type: t.type, rowCount };
  });
  return JSON.stringify(out, null, 2);
}

function quoteIdent(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`invalid identifier: ${name}`);
  }
  return `"${name}"`;
}

const TOOLS = [
  {
    name: 'execute_sql',
    description:
      'Read-only SQL against Aedifica SQLite (SELECT, PRAGMA, EXPLAIN, WITH). Use PRAGMA integrity_check and workspace_kv isolation queries. Writes are rejected.',
    inputSchema: {
      type: 'object',
      properties: { sql: { type: 'string', description: 'Single read-only SQL statement' } },
      required: ['sql'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_objects',
    description:
      'List SQLite tables/views with row counts, or describe one table (columns, indexes).',
    inputSchema: {
      type: 'object',
      properties: { table: { type: 'string', description: 'Optional table name' } },
      additionalProperties: false,
    },
  },
];

function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method } = msg;
  if (!method) return;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: msg.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'sqlite-readonly', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'ping') {
    if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    const name = msg.params?.name;
    const args = msg.params?.arguments || {};
    try {
      if (name === 'execute_sql') {
        textResult(id, executeSql(String(args.sql || '')));
        return;
      }
      if (name === 'search_objects') {
        textResult(id, searchObjects(args.table ? String(args.table) : ''));
        return;
      }
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } });
    } catch (e) {
      textResult(id, String(e?.message || e), true);
    }
    return;
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} });
}

let buffer = Buffer.alloc(0);

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) {
      const nl = buffer.indexOf('\n');
      if (nl === -1) break;
      const line = buffer.subarray(0, nl).toString('utf8').trim();
      buffer = buffer.subarray(nl + 1);
      if (!line) continue;
      try {
        handle(JSON.parse(line));
      } catch {
        /* ignore */
      }
      continue;
    }
    const header = buffer.subarray(0, headerEnd).toString('utf8');
    const match = header.match(/Content-Length:\s*(\d+)/i);
    if (!match) {
      buffer = buffer.subarray(headerEnd + 4);
      continue;
    }
    const len = Number(match[1]);
    const start = headerEnd + 4;
    if (buffer.length < start + len) break;
    const body = buffer.subarray(start, start + len).toString('utf8');
    buffer = buffer.subarray(start + len);
    try {
      handle(JSON.parse(body));
    } catch {
      /* ignore */
    }
  }
});

process.stdin.on('end', () => process.exit(0));
