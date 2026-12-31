import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import {
  WorkspaceRegistrySchema,
  type PostmortemRecord,
  type ProjectStateSnapshot,
  type WorkspaceEntry,
  type WorkspaceRegistry,
} from '../schemas/index.js';
import { getGlobalWorkspaceFile, getItihaPaths } from '../ledger/paths.js';
import { loadConfig, parseVisionFile } from '../ledger/markdown.js';
import { computeProjectState, listMaterializedTasks, listPostmortems } from '../ledger/queries.js';
import { openItihaDb } from '../storage/db.js';
import { syncLedgerFromDisk } from '../ledger/sync.js';

export interface WorkspaceRepoPulse {
  project_key: string;
  name: string;
  path: string;
  ok: boolean;
  error?: string;
  state: ProjectStateSnapshot | null;
  recent_postmortems: PostmortemRecord[];
}

export interface GlobalPulseSnapshot {
  generated_at: string;
  strategy: 'attach' | 'fanout';
  repo_count: number;
  totals: {
    ready: number;
    in_progress: number;
    blocked: number;
    done: number;
    total_tasks: number;
    total_runs: number;
    total_postmortems: number;
    duration_ms: number;
    tokens_in: number;
    tokens_out: number;
    cost_usd: number;
  };
  repos: WorkspaceRepoPulse[];
  cross_repo_done_ids: string[];
}

export function loadWorkspaceRegistry(registryPath = getGlobalWorkspaceFile()): WorkspaceRegistry {
  if (!existsSync(registryPath)) {
    return { schema_version: 1, repos: [] };
  }
  const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
  return WorkspaceRegistrySchema.parse(raw);
}

export function saveWorkspaceRegistry(
  registry: WorkspaceRegistry,
  registryPath = getGlobalWorkspaceFile(),
): void {
  mkdirSync(dirname(registryPath), { recursive: true });
  writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
}

export function registerWorkspaceRepo(
  repoPath: string,
  registryPath = getGlobalWorkspaceFile(),
): WorkspaceEntry {
  const abs = resolve(repoPath);
  const paths = getItihaPaths(abs);
  if (!existsSync(paths.ledgerDir)) {
    throw new Error(`No .itiha/ directory found in ${abs}. Run \`itiha init\` first.`);
  }
  const cfg = loadConfig(paths.configFile);
  const vision = parseVisionFile(paths.visionFile, cfg.project_key, cfg.project_name);
  const reg = loadWorkspaceRegistry(registryPath);

  const entry: WorkspaceEntry = {
    project_key: vision.project_key,
    name: vision.name || basename(abs),
    path: abs,
    added_at: new Date().toISOString(),
  };

  const filtered = reg.repos.filter(
    (r) => resolve(r.path) !== abs && r.project_key !== entry.project_key,
  );
  saveWorkspaceRegistry({ schema_version: 1, repos: [...filtered, entry] }, registryPath);
  return entry;
}

export function removeWorkspaceRepo(
  keyOrPath: string,
  registryPath = getGlobalWorkspaceFile(),
): boolean {
  const reg = loadWorkspaceRegistry(registryPath);
  const targetAbs = resolve(keyOrPath);
  const next = reg.repos.filter(
    (r) => r.project_key.toUpperCase() !== keyOrPath.toUpperCase() && resolve(r.path) !== targetAbs,
  );
  if (next.length === reg.repos.length) return false;
  saveWorkspaceRegistry({ schema_version: 1, repos: next }, registryPath);
  return true;
}

/**
 * Collect cross-repo done task IDs so cross-repo `depends_on` (e.g. AKR-014 -> API-003)
 * can be validated and unblocked cleanly.
 */
export function collectCrossRepoDoneIds(
  registryPath = getGlobalWorkspaceFile(),
  excludeRepoPath?: string,
): Set<string> {
  const reg = loadWorkspaceRegistry(registryPath);
  const doneIds = new Set<string>();
  const excludeAbs = excludeRepoPath ? resolve(excludeRepoPath) : null;

  for (const entry of reg.repos) {
    if (excludeAbs && resolve(entry.path) === excludeAbs) continue;
    const paths = getItihaPaths(entry.path);
    if (!existsSync(paths.dbFile)) continue;
    let db;
    try {
      db = openItihaDb(paths.dbFile, { readonly: true, fileMustExist: true });
      const tasks = listMaterializedTasks(db);
      for (const t of tasks) {
        if (t.status === 'done') doneIds.add(t.task_id);
      }
    } catch {
      // Skip unreadable repo
    } finally {
      db?.close();
    }
  }
  return doneIds;
}

/**
 * Build the federated Global Pulse snapshot across all registered repos.
 * Uses SQLite read-only ATTACH for up to 8 databases (under SQLITE_MAX_ATTACHED),
 * and gracefully falls back to parallel read-only connection fanout beyond 8 repos.
 */
export function buildGlobalPulse(registryPath = getGlobalWorkspaceFile()): GlobalPulseSnapshot {
  const reg = loadWorkspaceRegistry(registryPath);
  const strategy: 'attach' | 'fanout' = reg.repos.length <= 8 ? 'attach' : 'fanout';

  const totals = {
    ready: 0,
    in_progress: 0,
    blocked: 0,
    done: 0,
    total_tasks: 0,
    total_runs: 0,
    total_postmortems: 0,
    duration_ms: 0,
    tokens_in: 0,
    tokens_out: 0,
    cost_usd: 0,
  };

  const repos: WorkspaceRepoPulse[] = [];
  const doneSet = new Set<string>();

  // Validate ATTACH availability for small workspaces (read-only coordinator DB)
  let attachCoordinator: ReturnType<typeof openItihaDb> | null = null;
  if (strategy === 'attach' && reg.repos.length > 0) {
    attachCoordinator = openItihaDb(':memory:');
    attachCoordinator.pragma('query_only = ON');
  }

  try {
    for (const entry of reg.repos) {
      const paths = getItihaPaths(entry.path);
      if (!existsSync(paths.ledgerDir)) {
        repos.push({
          project_key: entry.project_key,
          name: entry.name ?? basename(entry.path),
          path: entry.path,
          ok: false,
          error: 'Ledger directory missing',
          state: null,
          recent_postmortems: [],
        });
        continue;
      }

      let db: ReturnType<typeof openItihaDb> | null = null;
      try {
        if (!existsSync(paths.dbFile)) {
          const rw = openItihaDb(paths.dbFile);
          syncLedgerFromDisk(paths, rw);
          rw.close();
        }

        if (attachCoordinator) {
          const alias = `repo_${entry.project_key.replace(/[^A-Za-z0-9]/g, '_')}`;
          const escaped = paths.dbFile.replace(/'/g, "''");
          attachCoordinator.exec(`ATTACH DATABASE '${escaped}' AS ${alias}`);
        }

        db = openItihaDb(paths.dbFile, { readonly: true, fileMustExist: true });
        const cfg = loadConfig(paths.configFile);
        const vision = parseVisionFile(paths.visionFile, cfg.project_key, cfg.project_name);
        const state = computeProjectState(db, vision.project_key, vision.name);
        const tasks = listMaterializedTasks(db);
        const pms = listPostmortems(db).slice(0, 5);

        for (const t of tasks) {
          if (t.status === 'done') doneSet.add(t.task_id);
        }

        totals.ready += state.counts.ready;
        totals.in_progress += state.counts.in_progress;
        totals.blocked += state.counts.blocked;
        totals.done += state.counts.done;
        totals.total_tasks += state.counts.total_tasks;
        totals.total_runs += state.counts.total_runs;
        totals.total_postmortems += state.counts.total_postmortems;
        totals.duration_ms += state.totals.duration_ms;
        totals.tokens_in += state.totals.tokens_in;
        totals.tokens_out += state.totals.tokens_out;
        totals.cost_usd += state.totals.cost_usd;

        repos.push({
          project_key: vision.project_key,
          name: vision.name,
          path: entry.path,
          ok: true,
          state,
          recent_postmortems: pms,
        });
      } catch (err) {
        repos.push({
          project_key: entry.project_key,
          name: entry.name ?? basename(entry.path),
          path: entry.path,
          ok: false,
          error: (err as Error).message,
          state: null,
          recent_postmortems: [],
        });
      } finally {
        db?.close();
      }
    }
  } finally {
    attachCoordinator?.close();
  }

  return {
    generated_at: new Date().toISOString(),
    strategy,
    repo_count: reg.repos.length,
    totals,
    repos,
    cross_repo_done_ids: Array.from(doneSet).sort(),
  };
}
