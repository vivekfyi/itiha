import { buildDashboardSnapshot } from '../snapshot/builder.js';
import { portableSnapshot, refreshPortableFiles } from '../snapshot/portable.js';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StorageAdapter } from '../storage/adapter.js';
import { withWriteLock } from '../storage/lock.js';
import { BoardEventSchema, RunEntrySchema, SessionEventSchema } from '../schemas/index.js';
import type { ItihaPaths } from './paths.js';
import { readJsonl } from './jsonl.js';
import { loadConfig, parseDecisionsDir, parsePostmortemsDir, parseVisionFile } from './markdown.js';
import { applyBoardEvent, computeProjectState } from './queries.js';

export interface SyncReport {
  runsIndexed: number;
  sessionsIndexed: number;
  decisionsIndexed: number;
  postmortemsIndexed: number;
  boardEventsApplied: number;
  errors: string[];
}

/** Rebuild/synchronize SQLite index from committed JSONL & Markdown source of truth. */
export function syncLedgerFromDisk(paths: ItihaPaths, db: StorageAdapter, persistState = true): SyncReport {
  return withWriteLock(paths.lockFile, () => {
    const report: SyncReport = {
      runsIndexed: 0,
      sessionsIndexed: 0,
      decisionsIndexed: 0,
      postmortemsIndexed: 0,
      boardEventsApplied: 0,
      errors: [],
    };

    const runTx = db.transaction(() => {
      // 1. Runs from index.jsonl
      const runsRes = readJsonl(paths.indexFile, RunEntrySchema);
      for (const e of runsRes.errors) {
        report.errors.push(`index.jsonl:${e.line}: ${e.message}`);
      }
      const upsertRun = db.prepare(
        `INSERT INTO runs (
          run_id, ts_start, ts_end, duration_ms, task_id, agent, model, attempt,
          error_class, status, verify_cmd, verify_exit_code, summary, files_changed_json,
          commit_sha, branch, worktree_path, session_path, postmortem_path,
          tokens_in, tokens_out, tokens_cached, estimated_cost_usd, raw_meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET
          ts_end = excluded.ts_end,
          duration_ms = excluded.duration_ms,
          task_id = excluded.task_id,
          status = excluded.status,
          error_class = excluded.error_class,
          attempt = excluded.attempt,
          summary = excluded.summary,
          verify_cmd = excluded.verify_cmd,
          verify_exit_code = excluded.verify_exit_code,
          commit_sha = excluded.commit_sha,
          session_path = COALESCE(excluded.session_path, runs.session_path),
          postmortem_path = COALESCE(excluded.postmortem_path, runs.postmortem_path),
          tokens_in = excluded.tokens_in,
          tokens_out = excluded.tokens_out,
          tokens_cached = excluded.tokens_cached,
          estimated_cost_usd = excluded.estimated_cost_usd`,
      );
      const linkRunStmt = db.prepare(
        `INSERT OR IGNORE INTO task_run_links (task_id, run_id) VALUES (?, ?)`,
      );

      for (const r of runsRes.items) {
        upsertRun.run(
          r.run_id,
          r.ts_start,
          r.ts_end,
          r.duration_ms,
          r.task_id ?? null,
          r.agent,
          r.model,
          r.attempt,
          r.error_class,
          r.status,
          r.verify_cmd ?? null,
          r.verify_exit_code ?? null,
          r.summary,
          JSON.stringify(r.files_changed),
          r.commit_sha ?? null,
          r.branch ?? null,
          r.worktree_path ?? null,
          r.session_path ?? null,
          r.postmortem_path ?? null,
          r.tokens?.input ?? 0,
          r.tokens?.output ?? 0,
          r.tokens?.cached ?? 0,
          r.estimated_cost_usd ?? 0,
          r.raw_meta ? JSON.stringify(r.raw_meta) : null,
        );
        if (r.task_id) {
          linkRunStmt.run(r.task_id, r.run_id);
        }
        report.runsIndexed++;

        // Index scrubbed session file if referenced
        if (r.session_path) {
          const sPath = join(paths.ledgerDir, r.session_path);
          if (existsSync(sPath) && sPath.endsWith('.jsonl')) {
            const sRes = readJsonl(sPath, SessionEventSchema);
            const upsertEv = db.prepare(
              `INSERT OR IGNORE INTO session_events (
                run_id, seq, ts, role, tool_name, content, truncated, raw_json
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            );
            for (const ev of sRes.items) {
              upsertEv.run(
                ev.run_id,
                ev.seq,
                ev.ts,
                ev.role,
                ev.tool_name ?? null,
                ev.content,
                ev.truncated ? 1 : 0,
                ev.raw ? JSON.stringify(ev.raw) : null,
              );
              report.sessionsIndexed++;
            }
          }
        }
      }

      // 2. Decisions
      const decisions = parseDecisionsDir(paths.decisionsDir);
      db.exec(`DELETE FROM decisions`);
      const insertDec = db.prepare(
        `INSERT INTO decisions (
          adr_id, slug, title, status, domain, supersedes_json, superseded_by_json,
          body, path, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const d of decisions) {
        insertDec.run(
          d.adr_id,
          d.slug,
          d.title,
          d.status,
          d.domain,
          JSON.stringify(d.supersedes),
          JSON.stringify(d.superseded_by),
          d.body,
          d.path,
          d.updated_at,
        );
        report.decisionsIndexed++;
      }

      // 3. Postmortems
      const pms = parsePostmortemsDir(paths.postmortemsDir);
      db.exec(`DELETE FROM postmortems`);
      const insertPm = db.prepare(
        `INSERT INTO postmortems (
          pm_id, task_id, run_id, title, root_cause, body, path, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of pms) {
        insertPm.run(p.pm_id, p.task_id, p.run_id, p.title, p.root_cause, p.body, p.path, p.created_at);
        report.postmortemsIndexed++;
      }

      // 4. Board events (replay archived milestones first, then active log)
      if (existsSync(paths.archiveDir)) {
        const archiveFiles = readdirSync(paths.archiveDir)
          .filter((f) => f.endsWith('.events.jsonl'))
          .sort();
        for (const af of archiveFiles) {
          const archRes = readJsonl(join(paths.archiveDir, af), BoardEventSchema);
          for (const e of archRes.errors) {
            report.errors.push(`archive/${af}:${e.line}: ${e.message}`);
          }
          for (const ev of archRes.items) {
            if (applyBoardEvent(db, ev)) {
              report.boardEventsApplied++;
            }
          }
        }
      }
      const evRes = readJsonl(paths.eventsFile, BoardEventSchema);
      for (const e of evRes.errors) {
        report.errors.push(`tasks.events.jsonl:${e.line}: ${e.message}`);
      }
      for (const ev of evRes.items) {
        if (applyBoardEvent(db, ev)) {
          report.boardEventsApplied++;
        }
      }
    });

    runTx();
    if (persistState && !report.errors.length) writeStateSnapshot(paths, db);
    return report;
  });
}

export function writeStateSnapshot(paths: ItihaPaths, db: StorageAdapter): void {
  const cfg = loadConfig(paths.configFile);
  const vision = parseVisionFile(paths.visionFile, cfg.project_key, cfg.project_name);
  const state = computeProjectState(db, vision.project_key, vision.name);
  mkdirSync(paths.boardDir, { recursive: true });
  writeFileSync(paths.stateFile, JSON.stringify(state, null, 2), 'utf8');
  if (['dashboard.md', 'snapshot.json'].some(name => existsSync(join(paths.ledgerDir, name)))) {
    const snapshot = buildDashboardSnapshot(paths, db, { includeSessions: 'none' });
    refreshPortableFiles(paths, portableSnapshot(snapshot, cfg));
  }
}

/** Validate board DAG for circular dependencies and missing acceptance criteria. */
export function validateBoardDag(
  tasks: Array<{
    task_id: string;
    depends_on: string[];
    acceptance: { checks: string[]; verify_cmd?: string };
    adr_ids: string[];
  }>,
  knownAdrIds: Set<string>,
  projectKey: string,
  crossRepoKnownIds: Set<string> = new Set(),
): { valid: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map(tasks.map((t) => [t.task_id, t]));

  // Cycle detection via 3-color DFS
  const state = new Map<string, 0 | 1 | 2>();
  const dfs = (id: string, stack: string[]) => {
    state.set(id, 1);
    const task = byId.get(id);
    if (task) {
      for (const dep of task.depends_on) {
        if (!byId.has(dep)) {
          if (dep.startsWith(`${projectKey}-`)) {
            errors.push(`Missing dependency: ${id} depends on unknown task ${dep}`);
          } else if (!crossRepoKnownIds.has(dep)) {
            warnings.push(`Cross-repo dependency: ${id} depends on ${dep} (verify in workspace registry)`);
          }
          continue;
        }
        const st = state.get(dep) ?? 0;
        if (st === 1) {
          errors.push(`Circular dependency detected: ${[...stack, id, dep].join(' -> ')}`);
        } else if (st === 0) {
          dfs(dep, [...stack, id]);
        }
      }
    }
    state.set(id, 2);
  };

  for (const t of tasks) {
    if ((state.get(t.task_id) ?? 0) === 0) dfs(t.task_id, []);
    if (!t.acceptance.verify_cmd && t.acceptance.checks.length === 0) {
      warnings.push(`Task ${t.task_id} defines no acceptance.checks or acceptance.verify_cmd`);
    }
    for (const adrId of t.adr_ids) {
      if (!knownAdrIds.has(adrId)) {
        errors.push(`Task ${t.task_id} references unknown ADR ${adrId}`);
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}
