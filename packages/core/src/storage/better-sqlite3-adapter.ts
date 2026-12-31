import Database from 'better-sqlite3';
import type { StatementLike, StorageAdapter } from './adapter.js';

export interface OpenSqliteOptions {
  readonly?: boolean;
  fileMustExist?: boolean;
  busyTimeoutMs?: number;
}

export function openBetterSqlite3(
  dbPath: string,
  options: OpenSqliteOptions = {},
): StorageAdapter {
  const db = new Database(dbPath, {
    readonly: options.readonly ?? false,
    fileMustExist: options.fileMustExist ?? false,
  });

  const busyTimeout = options.busyTimeoutMs ?? 5000;
  db.pragma(`busy_timeout = ${busyTimeout}`);
  if (!options.readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  db.pragma('foreign_keys = ON');

  return {
    driver: 'better-sqlite3',
    exec(sql: string) {
      db.exec(sql);
    },
    prepare(sql: string): StatementLike {
      const stmt = db.prepare(sql);
      return {
        run: (...params: unknown[]) => stmt.run(...params),
        get: <T = unknown>(...params: unknown[]) => stmt.get(...params) as T | undefined,
        all: <T = unknown>(...params: unknown[]) => stmt.all(...params) as T[],
      };
    },
    transaction<T>(fn: () => T): () => T {
      return db.transaction(fn);
    },
    pragma(pragma: string, opts?: { simple?: boolean }) {
      return db.pragma(pragma, opts);
    },
    hasFts5(): boolean {
      const rows = db.pragma('compile_options') as Array<{ compile_options: string }>;
      return rows.some((r) => r.compile_options.includes('ENABLE_FTS5'));
    },
    close() {
      db.close();
    },
  };
}
