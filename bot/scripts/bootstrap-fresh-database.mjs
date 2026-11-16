/**
 * One-time baseline for a NEW EMPTY PostgreSQL database only.
 * Historical migrations are not chronological: week_words precedes init.
 * Never use this script to repair or update a populated database.
 *
 * VERNATUN_ALLOW_FRESH_DATABASE_BASELINE=YES_CREATE_NEW_EMPTY_DATABASE
 * VERNATUN_FRESH_DATABASE_NAME=<exact database name from DATABASE_URL>
 * node scripts/bootstrap-fresh-database.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { config } from 'dotenv';
import { PrismaClient } from '@prisma/client';

const botRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
config({ path: path.join(botRoot, '..', '.env') });
process.chdir(botRoot);
process.umask(0o077);
const flag = 'YES_CREATE_NEW_EMPTY_DATABASE';
if (process.env.VERNATUN_ALLOW_FRESH_DATABASE_BASELINE !== flag) {
  console.error('Refused: explicit VERNATUN_ALLOW_FRESH_DATABASE_BASELINE flag is required');
  process.exit(1);
}

let url;
try {
  url = new URL(process.env.DATABASE_URL);
} catch {
  console.error('Refused: valid DATABASE_URL is required');
  process.exit(1);
}
const databaseName = decodeURIComponent(url.pathname.slice(1));
if (!['postgres:', 'postgresql:'].includes(url.protocol) || !databaseName ||
    databaseName !== process.env.VERNATUN_FRESH_DATABASE_NAME ||
    ['postgres', 'template0', 'template1'].includes(databaseName) ||
    (url.searchParams.get('schema') ?? 'public') !== 'public') {
  console.error('Refused: explicit matching fresh database name and public PostgreSQL schema required');
  process.exit(1);
}
if (process.platform === 'linux') {
  const service = spawnSync('systemctl', ['is-active', '--quiet', 'vernatun-bot.service']);
  if (service.status === 0) {
    console.error('Refused: stop vernatun-bot.service before initializing the database');
    process.exit(1);
  }
}

const prisma = new PrismaClient();
class BootstrapFailure extends Error {}
let backupDir;
let operation = 'preflight';
function runPrisma(args) {
  operation = `prisma ${args.slice(0, 2).join(' ')}`;
  const result = spawnSync(process.execPath, [path.join(botRoot, 'node_modules/prisma/build/index.js'), ...args], {
    env: process.env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  // Restricted diagnostic file: never print CLI errors containing connection details.
  fs.appendFileSync(path.join(backupDir, 'prisma.log'), `${operation}\n${result.stdout ?? ''}\n${result.stderr ?? ''}\n`, { mode: 0o600 });
  if (result.error || result.status !== 0) throw new BootstrapFailure(`${operation} failed`);
  console.log(`${operation}: OK`);
}

try {
  const actual = await prisma.$queryRaw`SELECT current_database() AS name`;
  if (actual[0]?.name !== databaseName) throw new BootstrapFailure('Database identity mismatch');
  const relations = await prisma.$queryRaw`
    SELECT n.nspname AS schema, c.relname AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND NOT (n.nspname = 'public' AND c.relname = '_prisma_migrations')`;
  if (relations.length) throw new BootstrapFailure('Database is not empty; bootstrap is forbidden');
  const enums = await prisma.$queryRaw`
    SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typtype = 'e' AND n.nspname NOT IN ('pg_catalog', 'information_schema')`;
  if (enums.length) throw new BootstrapFailure('Database contains enum types; manual review required');

  const migrationDirs = fs.readdirSync(path.join(botRoot, 'prisma/migrations'), { withFileTypes: true })
    .filter(x => x.isDirectory()).map(x => x.name).sort();
  const ledgerExists = await prisma.$queryRaw`SELECT to_regclass('public._prisma_migrations')::text AS name`;
  let attempts = [];
  if (ledgerExists[0]?.name) {
    attempts = await prisma.$queryRaw`SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"`;
    if (attempts.some(x => x.finished_at || !migrationDirs.includes(x.migration_name))) {
      throw new BootstrapFailure('Successful or unknown migration history found; manual review required');
    }
  }

  const backupRoot = process.env.VERNATUN_BOOTSTRAP_BACKUP_ROOT ?? '/var/backups/vernatun-bot';
  backupDir = path.join(backupRoot, `fresh-baseline-${new Date().toISOString().replace(/[^0-9]/g, '')}-${process.pid}`);
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const dumpEnv = {
    ...process.env, PGHOST: url.hostname, PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: databaseName, PGCONNECT_TIMEOUT: '15',
  };
  if (url.searchParams.has('sslmode')) dumpEnv.PGSSLMODE = url.searchParams.get('sslmode');
  operation = 'pre-bootstrap pg_dump';
  const dump = spawnSync('pg_dump', ['--format=custom', `--file=${path.join(backupDir, 'before.dump')}`], {
    env: dumpEnv, encoding: 'utf8',
  });
  if (dump.error || dump.status !== 0) throw new BootstrapFailure('Mandatory pg_dump failed; no database changes made');
  fs.copyFileSync(path.join(botRoot, 'prisma/schema.prisma'), path.join(backupDir, 'schema.prisma'));
  fs.writeFileSync(path.join(backupDir, 'baseline-migrations.json'), JSON.stringify(migrationDirs, null, 2), { mode: 0o600 });
  console.log(`Empty database verified and backed up: ${backupDir}`);

  // Resolve only failures, preserving the failed attempt records for audit.
  for (const name of new Set(attempts.filter(x => !x.rolled_back_at).map(x => x.migration_name))) {
    runPrisma(['migrate', 'resolve', '--rolled-back', name]);
  }
  // No reset or accept-data-loss flag: the target was verified to contain no application objects.
  runPrisma(['db', 'push', '--skip-generate']);
  // Compare the resulting database with the exact current datamodel before marking history.
  runPrisma(['migrate', 'diff', '--from-schema-datasource', 'prisma/schema.prisma',
    '--to-schema-datamodel', 'prisma/schema.prisma', '--exit-code']);
  for (const name of migrationDirs) runPrisma(['migrate', 'resolve', '--applied', name]);
  runPrisma(['migrate', 'status']);
  operation = 'minimal production defaults';
  await prisma.contentConfig.create({ data: {
    id: 1,
    forumTopicCommandGate: process.env.FORUM_TOPIC_COMMAND_GATE === '1',
    // Do not repeat old admin-rights cleanup after losing its migration marker.
    rankBadgeAdminCleanupDone: true,
  } });
  const [users, events, materials] = await Promise.all([
    prisma.user.count(), prisma.event.count(), prisma.material.count(),
  ]);
  if (users || events || materials) throw new BootstrapFailure('Unexpected application rows after bootstrap');
  console.log(`Fresh baseline complete: ${migrationDirs.length} migrations marked applied, config initialized, no demo rows`);
} catch (error) {
  if (backupDir) fs.writeFileSync(path.join(backupDir, 'failure.log'), String(error), { mode: 0o600 });
  console.error(`Bootstrap stopped at ${operation}: ${error instanceof BootstrapFailure ? error.message : 'database/command failure (details withheld)'}`);
  if (backupDir) console.error(`Backup/diagnostics: ${backupDir}. Do not rerun against a nonempty database.`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
