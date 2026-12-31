import { basename } from 'node:path';
import type { StorageAdapter } from '../storage/adapter.js';
import type { ItihaPaths } from '../ledger/paths.js';
import { loadConfig, parseVisionFile } from '../ledger/markdown.js';
import {
  computeProjectState,
  getSessionEvents,
  listDecisions,
  listMaterializedTasks,
  listPostmortems,
  listRuns,
} from '../ledger/queries.js';
import type { DashboardSnapshot, SessionEventRecord } from '../schemas/index.js';

export type SessionIncludeMode = 'recent' | 'all' | 'none';

export function buildDashboardSnapshot(
  paths: ItihaPaths,
  db: StorageAdapter,
  opts: { includeSessions?: SessionIncludeMode; maxSessions?: number } = {},
): DashboardSnapshot {
  const cfg = loadConfig(paths.configFile);
  const vision = parseVisionFile(paths.visionFile, cfg.project_key, cfg.project_name);
  const state = computeProjectState(db, vision.project_key, vision.name);
  const tasks = listMaterializedTasks(db);
  const runs = listRuns(db, { limit: 250 });
  const decisions = listDecisions(db);
  const postmortems = listPostmortems(db);

  const includeMode = opts.includeSessions ?? 'recent';
  const maxSessions = opts.maxSessions ?? 50;
  const sessions: Record<string, SessionEventRecord[]> = {};

  if (includeMode !== 'none') {
    const targetRuns = includeMode === 'all' ? runs : runs.slice(0, maxSessions);
    for (const run of targetRuns) {
      const { events } = getSessionEvents(db, run.run_id, 0, 200);
      if (events.length > 0) {
        sessions[run.run_id] = events;
      }
    }
  }

  return {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    repo_name: basename(paths.repoRoot),
    state,
    vision,
    tasks,
    runs,
    decisions,
    postmortems,
    sessions,
  };
}
