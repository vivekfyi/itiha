import type { StorageAdapter } from '../storage/adapter.js';
import { toFtsQuery } from '../storage/db.js';
import type {
  BoardEvent,
  DecisionRecord,
  MaterializedTask,
  PostmortemRecord,
  ProjectStateSnapshot,
  RunSummaryRecord,
  SearchResultItem,
  SessionEventRecord,
  TaskNote,
  TaskStatus,
  TaskTelemetryRollup,
} from '../schemas/index.js';
import { parseTaskSeq } from './ids.js';

function emptyTelemetry(): TaskTelemetryRollup {
  return {
    run_count: 0,
    total_duration_ms: 0,
    total_tokens_in: 0,
    total_tokens_out: 0,
    total_tokens_cached: 0,
    total_cost_usd: 0,
    max_attempt: 0,
    agents_models: [],
  };
}

interface TaskRow {
  task_id: string;
  title: string;
  description: string;
  type: 'task' | 'checkpoint';
  status: TaskStatus;
  milestone: string | null;
  owner_type: 'human' | 'agent' | 'unassigned';
  owner_id: string | null;
  locked_by: string | null;
  branch: string | null;
  depends_on_json: string;
  allowed_paths_json: string | null;
  acceptance_json: string;
  adr_ids_json: string;
  postmortem_paths_json: string;
  notes_json: string;
  updated_at: string;
}

interface TelemetryRow {
  task_id: string;
  run_count: number;
  total_duration_ms: number;
  total_tokens_in: number;
  total_tokens_out: number;
  total_tokens_cached: number;
  total_cost_usd: number;
  max_attempt: number;
  agents_models: string;
}

interface RunRow {
  run_id: string;
  ts_start: string;
  ts_end: string;
  duration_ms: number;
  task_id: string | null;
  agent: string;
  model: string;
  attempt: number;
  error_class: RunSummaryRecord['error_class'];
  status: RunSummaryRecord['status'];
  verify_cmd: string | null;
  verify_exit_code: number | null;
  summary: string;
  files_changed_json: string;
  commit_sha: string | null;
  branch: string | null;
  session_path: string | null;
  postmortem_path: string | null;
  tokens_in: number;
  tokens_out: number;
  tokens_cached: number;
  estimated_cost_usd: number;
}

function mapRunRow(r: RunRow): RunSummaryRecord {
  return {
    run_id: r.run_id,
    ts_start: r.ts_start,
    ts_end: r.ts_end,
    duration_ms: r.duration_ms,
    task_id: r.task_id,
    agent: r.agent,
    model: r.model,
    attempt: r.attempt,
    error_class: r.error_class,
    status: r.status,
    verify_cmd: r.verify_cmd,
    verify_exit_code: r.verify_exit_code,
    summary: r.summary,
    files_changed: JSON.parse(r.files_changed_json) as string[],
    commit_sha: r.commit_sha,
    branch: r.branch,
    session_path: r.session_path,
    postmortem_path: r.postmortem_path,
    tokens_in: r.tokens_in,
    tokens_out: r.tokens_out,
    tokens_cached: r.tokens_cached,
    estimated_cost_usd: r.estimated_cost_usd,
  };
}

/** Apply a single append-only BoardEvent idempotently inside SQLite. */
export function applyBoardEvent(db: StorageAdapter, ev: BoardEvent): boolean {
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO board_events (event_id, ts, task_id, op, payload_json)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(ev.event_id, ev.ts, ev.task_id, ev.op, JSON.stringify(ev));

  if (inserted.changes === 0) return false;

  switch (ev.op) {
    case 'create_task': {
      db.prepare(
        `INSERT OR REPLACE INTO tasks (
          task_id, title, description, type, status, milestone, owner_type, owner_id,
          locked_by, branch, depends_on_json, allowed_paths_json, acceptance_json,
          adr_ids_json, postmortem_paths_json, notes_json, updated_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, NULL, NULL, ?, ?, ?, '[]', '[]', '[]', ?)`,
      ).run(
        ev.task_id,
        ev.title,
        ev.description,
        ev.type,
        ev.milestone ?? null,
        ev.owner.type,
        ev.owner.id ?? null,
        JSON.stringify(ev.depends_on),
        ev.allowed_paths ? JSON.stringify(ev.allowed_paths) : null,
        JSON.stringify(ev.acceptance),
        ev.ts,
      );
      break;
    }
    case 'set_status': {
      db.prepare(
        `UPDATE tasks
         SET status = ?,
             locked_by = COALESCE(?, locked_by),
             branch = COALESCE(?, branch),
             updated_at = ?
         WHERE task_id = ?`,
      ).run(
        ev.status,
        ev.locked_by === undefined ? null : ev.locked_by,
        ev.branch === undefined ? null : ev.branch,
        ev.ts,
        ev.task_id,
      );
      if (ev.locked_by === null) {
        db.prepare(`UPDATE tasks SET locked_by = NULL WHERE task_id = ?`).run(ev.task_id);
      }
      if (ev.branch === null) {
        db.prepare(`UPDATE tasks SET branch = NULL WHERE task_id = ?`).run(ev.task_id);
      }
      break;
    }
    case 'set_owner': {
      db.prepare(
        `UPDATE tasks SET owner_type = ?, owner_id = ?, updated_at = ? WHERE task_id = ?`,
      ).run(ev.owner.type, ev.owner.id ?? null, ev.ts, ev.task_id);
      break;
    }
    case 'link_run': {
      db.prepare(
        `INSERT OR IGNORE INTO task_run_links (task_id, run_id) VALUES (?, ?)`,
      ).run(ev.task_id, ev.run_id);
      db.prepare(`UPDATE tasks SET updated_at = ? WHERE task_id = ?`).run(ev.ts, ev.task_id);
      break;
    }
    case 'link_adr': {
      const row = db
        .prepare(`SELECT adr_ids_json FROM tasks WHERE task_id = ?`)
        .get<{ adr_ids_json: string }>(ev.task_id);
      if (row) {
        const set = new Set<string>(JSON.parse(row.adr_ids_json) as string[]);
        set.add(ev.adr_id);
        db.prepare(`UPDATE tasks SET adr_ids_json = ?, updated_at = ? WHERE task_id = ?`).run(
          JSON.stringify(Array.from(set)),
          ev.ts,
          ev.task_id,
        );
      }
      break;
    }
    case 'link_postmortem': {
      const row = db
        .prepare(`SELECT postmortem_paths_json FROM tasks WHERE task_id = ?`)
        .get<{ postmortem_paths_json: string }>(ev.task_id);
      if (row) {
        const set = new Set<string>(JSON.parse(row.postmortem_paths_json) as string[]);
        set.add(ev.postmortem_path);
        db.prepare(
          `UPDATE tasks SET postmortem_paths_json = ?, updated_at = ? WHERE task_id = ?`,
        ).run(JSON.stringify(Array.from(set)), ev.ts, ev.task_id);
      }
      break;
    }
    case 'add_note': {
      const row = db
        .prepare(`SELECT notes_json FROM tasks WHERE task_id = ?`)
        .get<{ notes_json: string }>(ev.task_id);
      if (row) {
        const notes = JSON.parse(row.notes_json) as TaskNote[];
        notes.push({
          event_id: ev.event_id,
          ts: ev.ts,
          actor: ev.actor,
          note: ev.note,
          inject_next_attempt: ev.inject_next_attempt,
        });
        db.prepare(`UPDATE tasks SET notes_json = ?, updated_at = ? WHERE task_id = ?`).run(
          JSON.stringify(notes),
          ev.ts,
          ev.task_id,
        );
      }
      break;
    }
  }
  return true;
}

export function getNextTaskSeq(db: StorageAdapter, projectKey: string): number {
  const rows = db.prepare(`SELECT task_id FROM tasks`).all<{ task_id: string }>();
  let max = 0;
  for (const r of rows) {
    const seq = parseTaskSeq(r.task_id, projectKey);
    if (seq !== null && seq > max) max = seq;
  }
  return max + 1;
}

export function listMaterializedTasks(
  db: StorageAdapter,
  filters: {
    milestone?: string;
    status?: TaskStatus;
    owner?: 'human' | 'agent' | 'unassigned';
    ready?: boolean;
  } = {},
): MaterializedTask[] {
  const rows = db.prepare(`SELECT * FROM tasks ORDER BY task_id ASC`).all<TaskRow>();
  const telemetryRows = db.prepare(`SELECT * FROM task_telemetry`).all<TelemetryRow>();
  const telemetryMap = new Map<string, TaskTelemetryRollup>();
  for (const t of telemetryRows) {
    telemetryMap.set(t.task_id, {
      run_count: t.run_count,
      total_duration_ms: t.total_duration_ms,
      total_tokens_in: t.total_tokens_in,
      total_tokens_out: t.total_tokens_out,
      total_tokens_cached: t.total_tokens_cached,
      total_cost_usd: t.total_cost_usd,
      max_attempt: t.max_attempt,
      agents_models: t.agents_models ? t.agents_models.split(',').filter(Boolean) : [],
    });
  }

  const linkRows = db
    .prepare(`SELECT task_id, run_id FROM task_run_links`)
    .all<{ task_id: string; run_id: string }>();
  const linksMap = new Map<string, string[]>();
  for (const l of linkRows) {
    const arr = linksMap.get(l.task_id) ?? [];
    arr.push(l.run_id);
    linksMap.set(l.task_id, arr);
  }

  const doneSet = new Set(rows.filter((r) => r.status === 'done').map((r) => r.task_id));

  let tasks: MaterializedTask[] = rows.map((r) => {
    const deps = JSON.parse(r.depends_on_json) as string[];
    const allDepsDone = deps.every((d) => doneSet.has(d));
    const isReady = r.status === 'pending' && allDepsDone && r.owner_type !== 'human';
    return {
      task_id: r.task_id,
      title: r.title,
      description: r.description,
      type: r.type,
      status: r.status,
      milestone: r.milestone,
      owner: r.owner_id ? { type: r.owner_type, id: r.owner_id } : { type: r.owner_type },
      locked_by: r.locked_by,
      branch: r.branch,
      depends_on: deps,
      allowed_paths: r.allowed_paths_json ? (JSON.parse(r.allowed_paths_json) as string[]) : null,
      acceptance: JSON.parse(r.acceptance_json) as MaterializedTask['acceptance'],
      run_ids: linksMap.get(r.task_id) ?? [],
      adr_ids: JSON.parse(r.adr_ids_json) as string[],
      postmortem_paths: JSON.parse(r.postmortem_paths_json) as string[],
      notes: JSON.parse(r.notes_json) as TaskNote[],
      updated_at: r.updated_at,
      is_ready: isReady,
      telemetry: telemetryMap.get(r.task_id) ?? emptyTelemetry(),
    };
  });

  if (filters.milestone) {
    tasks = tasks.filter((t) => t.milestone === filters.milestone);
  }
  if (filters.status) {
    tasks = tasks.filter((t) => t.status === filters.status);
  }
  if (filters.owner) {
    tasks = tasks.filter((t) => t.owner.type === filters.owner);
  }
  if (filters.ready) {
    tasks = tasks.filter((t) => t.is_ready);
  }
  return tasks;
}

export function getTaskById(db: StorageAdapter, taskId: string): MaterializedTask | null {
  return listMaterializedTasks(db).find((t) => t.task_id === taskId) ?? null;
}

export function listRuns(
  db: StorageAdapter,
  filters: { taskId?: string; status?: string; agent?: string; limit?: number } = {},
): RunSummaryRecord[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.taskId) {
    clauses.push('task_id = ?');
    params.push(filters.taskId);
  }
  if (filters.status) {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  if (filters.agent) {
    clauses.push('agent = ?');
    params.push(filters.agent);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(filters.limit ?? 50, 500));
  params.push(limit);
  const rows = db
    .prepare(`SELECT * FROM runs ${where} ORDER BY ts_end DESC, run_id DESC LIMIT ?`)
    .all<RunRow>(...params);
  return rows.map(mapRunRow);
}

export function listDecisions(db: StorageAdapter): DecisionRecord[] {
  const rows = db
    .prepare(`SELECT * FROM decisions ORDER BY adr_id ASC`)
    .all<{
      adr_id: string;
      slug: string;
      title: string;
      status: string;
      domain: string | null;
      supersedes_json: string;
      superseded_by_json: string;
      body: string;
      path: string;
      updated_at: string;
    }>();
  return rows.map((r) => ({
    adr_id: r.adr_id,
    slug: r.slug,
    title: r.title,
    status: r.status,
    domain: r.domain,
    supersedes: JSON.parse(r.supersedes_json) as string[],
    superseded_by: JSON.parse(r.superseded_by_json) as string[],
    body: r.body,
    path: r.path,
    updated_at: r.updated_at,
  }));
}

export function listPostmortems(db: StorageAdapter): PostmortemRecord[] {
  return db
    .prepare(`SELECT * FROM postmortems ORDER BY created_at DESC`)
    .all<PostmortemRecord>();
}

export function getSessionEvents(
  db: StorageAdapter,
  runId: string,
  offset = 0,
  limit = 200,
): { events: SessionEventRecord[]; total: number } {
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS c FROM session_events WHERE run_id = ?`)
    .get<{ c: number }>(runId);
  const rows = db
    .prepare(
      `SELECT seq, run_id, ts, role, tool_name, content, truncated
       FROM session_events WHERE run_id = ? ORDER BY seq ASC LIMIT ? OFFSET ?`,
    )
    .all<{
      seq: number;
      run_id: string;
      ts: string;
      role: string;
      tool_name: string | null;
      content: string;
      truncated: number;
    }>(runId, limit, offset);
  return {
    events: rows.map((r) => ({ ...r, truncated: r.truncated === 1 })),
    total: totalRow?.c ?? 0,
  };
}

export function searchDecisionsFts(
  db: StorageAdapter,
  query: string,
  domain?: string,
  limit = 10,
): DecisionRecord[] {
  const fts = toFtsQuery(query);
  if (!fts) {
    const all = listDecisions(db);
    return (domain ? all.filter((d) => d.domain === domain) : all).slice(0, limit);
  }
  const rows = db
    .prepare(
      `SELECT d.* FROM decisions_fts f
       JOIN decisions d ON d.rowid = f.rowid
       WHERE decisions_fts MATCH ?
       ${domain ? 'AND d.domain = ?' : ''}
       ORDER BY bm25(decisions_fts) LIMIT ?`,
    )
    .all<{
      adr_id: string;
      slug: string;
      title: string;
      status: string;
      domain: string | null;
      supersedes_json: string;
      superseded_by_json: string;
      body: string;
      path: string;
      updated_at: string;
    }>(...(domain ? [fts, domain, limit] : [fts, limit]));
  return rows.map((r) => ({
    adr_id: r.adr_id,
    slug: r.slug,
    title: r.title,
    status: r.status,
    domain: r.domain,
    supersedes: JSON.parse(r.supersedes_json) as string[],
    superseded_by: JSON.parse(r.superseded_by_json) as string[],
    body: r.body,
    path: r.path,
    updated_at: r.updated_at,
  }));
}

export function searchPostmortemsFts(
  db: StorageAdapter,
  query: string,
  limit = 10,
): PostmortemRecord[] {
  const fts = toFtsQuery(query);
  if (!fts) return listPostmortems(db).slice(0, limit);
  return db
    .prepare(
      `SELECT p.* FROM postmortems_fts f
       JOIN postmortems p ON p.rowid = f.rowid
       WHERE postmortems_fts MATCH ?
       ORDER BY bm25(postmortems_fts) LIMIT ?`,
    )
    .all<PostmortemRecord>(fts, limit);
}

export function searchAllFts(db: StorageAdapter, query: string, limit = 20): SearchResultItem[] {
  const fts = toFtsQuery(query);
  if (!fts) return [];
  const results: SearchResultItem[] = [];

  const decisions = db
    .prepare(
      `SELECT d.adr_id, d.title, d.domain, d.status, snippet(decisions_fts, 2, '[', ']', '…', 18) AS snip
       FROM decisions_fts JOIN decisions d ON d.rowid = decisions_fts.rowid
       WHERE decisions_fts MATCH ? ORDER BY bm25(decisions_fts) LIMIT ?`,
    )
    .all<{ adr_id: string; title: string; domain: string | null; status: string; snip: string }>(
      fts,
      Math.ceil(limit / 2),
    );
  for (const d of decisions) {
    results.push({
      kind: 'decision',
      id: d.adr_id,
      title: `ADR-${d.adr_id}: ${d.title}`,
      snippet: d.snip,
      meta: { domain: d.domain, status: d.status },
    });
  }

  const pms = db
    .prepare(
      `SELECT p.pm_id, p.title, p.task_id, p.run_id, snippet(postmortems_fts, 2, '[', ']', '…', 18) AS snip
       FROM postmortems_fts JOIN postmortems p ON p.rowid = postmortems_fts.rowid
       WHERE postmortems_fts MATCH ? ORDER BY bm25(postmortems_fts) LIMIT ?`,
    )
    .all<{ pm_id: string; title: string; task_id: string | null; run_id: string | null; snip: string }>(
      fts,
      Math.ceil(limit / 2),
    );
  for (const p of pms) {
    results.push({
      kind: 'postmortem',
      id: p.pm_id,
      title: p.title,
      snippet: p.snip,
      meta: { task_id: p.task_id, run_id: p.run_id },
    });
  }

  const sessions = db
    .prepare(
      `SELECT s.run_id, s.seq, s.role, s.tool_name, snippet(session_events_fts, 0, '[', ']', '…', 18) AS snip
       FROM session_events_fts JOIN session_events s ON s.id = session_events_fts.rowid
       WHERE session_events_fts MATCH ? ORDER BY bm25(session_events_fts) LIMIT ?`,
    )
    .all<{ run_id: string; seq: number; role: string; tool_name: string | null; snip: string }>(
      fts,
      limit,
    );
  for (const s of sessions) {
    results.push({
      kind: 'session',
      id: `${s.run_id}#${s.seq}`,
      title: `Run ${s.run_id.slice(0, 14)}… (${s.role}${s.tool_name ? `:${s.tool_name}` : ''})`,
      snippet: s.snip,
      meta: { run_id: s.run_id, seq: s.seq, role: s.role },
    });
  }

  return results.slice(0, limit);
}

export function computeProjectState(
  db: StorageAdapter,
  projectKey: string,
  projectName: string,
): ProjectStateSnapshot {
  const tasks = listMaterializedTasks(db);
  const runs = listRuns(db, { limit: 1 });
  const counts = {
    pending: 0,
    in_progress: 0,
    blocked: 0,
    done: 0,
    cancelled: 0,
    ready: 0,
    total_tasks: tasks.length,
    total_runs: (db.prepare(`SELECT COUNT(*) AS c FROM runs`).get<{ c: number }>()?.c) ?? 0,
    total_decisions: (db.prepare(`SELECT COUNT(*) AS c FROM decisions`).get<{ c: number }>()?.c) ?? 0,
    total_postmortems: (db.prepare(`SELECT COUNT(*) AS c FROM postmortems`).get<{ c: number }>()?.c) ?? 0,
  };

  for (const t of tasks) {
    counts[t.status]++;
    if (t.is_ready) counts.ready++;
  }

  const totalsRow = db
    .prepare(
      `SELECT
        COALESCE(SUM(duration_ms), 0) AS duration_ms,
        COALESCE(SUM(tokens_in), 0) AS tokens_in,
        COALESCE(SUM(tokens_out), 0) AS tokens_out,
        COALESCE(SUM(tokens_cached), 0) AS tokens_cached,
        COALESCE(SUM(estimated_cost_usd), 0.0) AS cost_usd
       FROM runs`,
    )
    .get<ProjectStateSnapshot['totals']>();

  return {
    project_key: projectKey,
    project_name: projectName,
    generated_at: new Date().toISOString(),
    counts,
    totals: totalsRow ?? {
      duration_ms: 0,
      tokens_in: 0,
      tokens_out: 0,
      tokens_cached: 0,
      cost_usd: 0,
    },
    active_tasks: tasks.filter((t) => t.status === 'in_progress'),
    blocked_tasks: tasks.filter((t) => t.status === 'blocked'),
    last_run: runs[0] ?? null,
  };
}
