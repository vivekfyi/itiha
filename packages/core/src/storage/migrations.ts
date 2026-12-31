import type { StorageAdapter } from './adapter.js';

export const SCHEMA_VERSION = 1;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  ts_start TEXT NOT NULL,
  ts_end TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  task_id TEXT,
  agent TEXT NOT NULL,
  model TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  error_class TEXT NOT NULL DEFAULT 'none',
  status TEXT NOT NULL,
  verify_cmd TEXT,
  verify_exit_code INTEGER,
  summary TEXT NOT NULL,
  files_changed_json TEXT NOT NULL DEFAULT '[]',
  commit_sha TEXT,
  branch TEXT,
  worktree_path TEXT,
  session_path TEXT,
  postmortem_path TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  tokens_cached INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  raw_meta_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id);
CREATE INDEX IF NOT EXISTS idx_runs_ts ON runs(ts_end DESC);

CREATE TABLE IF NOT EXISTS session_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  role TEXT NOT NULL,
  tool_name TEXT,
  content TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  raw_json TEXT,
  UNIQUE(run_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_session_events_run ON session_events(run_id, seq);

CREATE VIRTUAL TABLE IF NOT EXISTS session_events_fts USING fts5(
  content,
  tool_name,
  content='session_events',
  content_rowid='id',
  tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS session_events_ai AFTER INSERT ON session_events BEGIN
  INSERT INTO session_events_fts(rowid, content, tool_name)
  VALUES (new.id, new.content, new.tool_name);
END;
CREATE TRIGGER IF NOT EXISTS session_events_ad AFTER DELETE ON session_events BEGIN
  INSERT INTO session_events_fts(session_events_fts, rowid, content, tool_name)
  VALUES ('delete', old.id, old.content, old.tool_name);
END;
CREATE TRIGGER IF NOT EXISTS session_events_au AFTER UPDATE ON session_events BEGIN
  INSERT INTO session_events_fts(session_events_fts, rowid, content, tool_name)
  VALUES ('delete', old.id, old.content, old.tool_name);
  INSERT INTO session_events_fts(rowid, content, tool_name)
  VALUES (new.id, new.content, new.tool_name);
END;

CREATE TABLE IF NOT EXISTS decisions (
  adr_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  domain TEXT,
  supersedes_json TEXT NOT NULL DEFAULT '[]',
  superseded_by_json TEXT NOT NULL DEFAULT '[]',
  body TEXT NOT NULL,
  path TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS decisions_fts USING fts5(
  title, domain, body,
  content='decisions',
  content_rowid='rowid',
  tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS decisions_ai AFTER INSERT ON decisions BEGIN
  INSERT INTO decisions_fts(rowid, title, domain, body)
  VALUES (new.rowid, new.title, new.domain, new.body);
END;
CREATE TRIGGER IF NOT EXISTS decisions_ad AFTER DELETE ON decisions BEGIN
  INSERT INTO decisions_fts(decisions_fts, rowid, title, domain, body)
  VALUES ('delete', old.rowid, old.title, old.domain, old.body);
END;
CREATE TRIGGER IF NOT EXISTS decisions_au AFTER UPDATE ON decisions BEGIN
  INSERT INTO decisions_fts(decisions_fts, rowid, title, domain, body)
  VALUES ('delete', old.rowid, old.title, old.domain, old.body);
  INSERT INTO decisions_fts(rowid, title, domain, body)
  VALUES (new.rowid, new.title, new.domain, new.body);
END;

CREATE TABLE IF NOT EXISTS postmortems (
  pm_id TEXT PRIMARY KEY,
  task_id TEXT,
  run_id TEXT,
  title TEXT NOT NULL,
  root_cause TEXT NOT NULL,
  body TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS postmortems_fts USING fts5(
  title, root_cause, body,
  content='postmortems',
  content_rowid='rowid',
  tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS postmortems_ai AFTER INSERT ON postmortems BEGIN
  INSERT INTO postmortems_fts(rowid, title, root_cause, body)
  VALUES (new.rowid, new.title, new.root_cause, new.body);
END;
CREATE TRIGGER IF NOT EXISTS postmortems_ad AFTER DELETE ON postmortems BEGIN
  INSERT INTO postmortems_fts(postmortems_fts, rowid, title, root_cause, body)
  VALUES ('delete', old.rowid, old.title, old.root_cause, old.body);
END;
CREATE TRIGGER IF NOT EXISTS postmortems_au AFTER UPDATE ON postmortems BEGIN
  INSERT INTO postmortems_fts(postmortems_fts, rowid, title, root_cause, body)
  VALUES ('delete', old.rowid, old.title, old.root_cause, old.body);
  INSERT INTO postmortems_fts(rowid, title, root_cause, body)
  VALUES (new.rowid, new.title, new.root_cause, new.body);
END;

CREATE TABLE IF NOT EXISTS board_events (
  event_id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  task_id TEXT NOT NULL,
  op TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_events_task ON board_events(task_id, ts);

CREATE TABLE IF NOT EXISTS tasks (
  task_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'task',
  status TEXT NOT NULL DEFAULT 'pending',
  milestone TEXT,
  owner_type TEXT NOT NULL DEFAULT 'unassigned',
  owner_id TEXT,
  locked_by TEXT,
  branch TEXT,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  allowed_paths_json TEXT,
  acceptance_json TEXT NOT NULL DEFAULT '{"checks":[]}',
  adr_ids_json TEXT NOT NULL DEFAULT '[]',
  postmortem_paths_json TEXT NOT NULL DEFAULT '[]',
  notes_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_run_links (
  task_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  PRIMARY KEY (task_id, run_id)
);

CREATE VIEW IF NOT EXISTS task_telemetry AS
SELECT
  l.task_id,
  COUNT(DISTINCT r.run_id) AS run_count,
  COALESCE(SUM(r.duration_ms), 0) AS total_duration_ms,
  COALESCE(SUM(r.tokens_in), 0) AS total_tokens_in,
  COALESCE(SUM(r.tokens_out), 0) AS total_tokens_out,
  COALESCE(SUM(r.tokens_cached), 0) AS total_tokens_cached,
  COALESCE(SUM(r.estimated_cost_usd), 0.0) AS total_cost_usd,
  COALESCE(MAX(r.attempt), 0) AS max_attempt,
  COALESCE(GROUP_CONCAT(DISTINCT r.agent || ':' || r.model), '') AS agents_models
FROM task_run_links l
JOIN runs r ON r.run_id = l.run_id
GROUP BY l.task_id;
`;

export function runMigrations(db: StorageAdapter): void {
  db.exec(SCHEMA_SQL);
  db.prepare(
    `INSERT INTO meta (key, value) VALUES ('schema_version', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(String(SCHEMA_VERSION));
}
