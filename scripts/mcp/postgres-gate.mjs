#!/usr/bin/env node
/**
 * Postgres MCP gate.
 *
 * Without URI: status tool so Cursor MCP stays green.
 * With POSTGRES_URI / DATABASE_URL / AEDIFICA_POSTGRES_URI: exec @database-mcp/postgres read-only.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const envFile = path.join(root, '.cursor', 'postgres.env');

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const text = fs.readFileSync(filePath, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

loadDotEnv(envFile);

const uri = (
  process.env.POSTGRES_URI ||
  process.env.AEDIFICA_POSTGRES_URI ||
  process.env.DATABASE_URL ||
  ''
).trim();

function npxCmd() {
  if (process.platform === 'win32') {
    const fromTools = path.join('D:', 'Applications', 'Tools', 'node', 'npx.cmd');
    if (fs.existsSync(fromTools)) return fromTools;
  }
  return process.platform === 'win32' ? 'npx.cmd' : 'npx';
}

if (uri) {
  const child = spawn(npxCmd(), ['-y', '@database-mcp/postgres'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: uri,
    },
    windowsHide: true,
  });
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 1);
  });
} else {
  runStub();
}

function send(msg) {
  const json = JSON.stringify(msg);
  const buf = Buffer.from(json, 'utf8');
  process.stdout.write(`Content-Length: ${buf.length}\r\n\r\n`);
  process.stdout.write(buf);
}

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
        serverInfo: { name: 'postgres-gate', version: '1.0.0' },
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
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'postgres_status',
            description:
              'Reports whether Postgres MCP is configured. Localhost often uses SQLite.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
        ],
      },
    });
    return;
  }
  if (method === 'tools/call') {
    const name = msg.params?.name;
    if (name === 'postgres_status') {
      const text = [
        'Postgres MCP is gated until a URI is set.',
        'Localhost data: use the sqlite MCP (read-only) when a DB file exists.',
        'To enable: copy .cursor/postgres.env.example → .cursor/postgres.env',
        'and set POSTGRES_URI=postgres://readonly_user@host:5432/app',
        'or DATABASE_URL. Then reload Cursor MCP.',
        'Never pass --allow-write.',
      ].join('\n');
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text }] },
      });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown tool: ${name}` },
    });
    return;
  }
  if (id !== undefined) {
    send({
      jsonrpc: '2.0',
      id,
      result: {},
    });
  }
}

function runStub() {
  process.stdin.on('data', onChunk);
  process.stdin.on('end', () => process.exit(0));
}

let buffer = Buffer.alloc(0);

function onChunk(chunk) {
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
        /* ignore incomplete */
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
}
