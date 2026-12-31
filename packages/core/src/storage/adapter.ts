export interface StatementLike {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get<T = unknown>(...params: unknown[]): T | undefined;
  all<T = unknown>(...params: unknown[]): T[];
}

export interface StorageAdapter {
  readonly driver: 'better-sqlite3' | 'node:sqlite';
  exec(sql: string): void;
  prepare(sql: string): StatementLike;
  transaction<T>(fn: () => T): () => T;
  pragma(pragma: string, options?: { simple?: boolean }): unknown;
  hasFts5(): boolean;
  close(): void;
}
