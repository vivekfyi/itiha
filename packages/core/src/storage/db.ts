import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { StorageAdapter } from './adapter.js';
import { openBetterSqlite3, type OpenSqliteOptions } from './better-sqlite3-adapter.js';
import { runMigrations } from './migrations.js';

export function openItihaDb(dbPath: string, options: OpenSqliteOptions = {}): StorageAdapter {
  if (!options.readonly && dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = openBetterSqlite3(dbPath, options);
  if (!options.readonly) {
    runMigrations(db);
  }
  return db;
}

/** Escape arbitrary user input into a safe FTS5 MATCH prefix query. */
export function toFtsQuery(raw: string): string {
  const terms = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[^A-Za-z0-9_-]/g, ''))
    .filter((t) => t.length > 0);
  if (terms.length === 0) return '';
  return terms.map((t) => `"${t}"*`).join(' AND ');
}

export function getMeta(db: StorageAdapter, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get<{ value: string }>(key);
  return row?.value ?? null;
}

export function setMeta(db: StorageAdapter, key: string, value: string): void {
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}
