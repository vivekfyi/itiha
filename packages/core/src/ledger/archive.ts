import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StorageAdapter } from '../storage/adapter.js';
import { withWriteLock } from '../storage/lock.js';
import { BoardEventSchema, type BoardEvent } from '../schemas/index.js';
import type { ItihaPaths } from './paths.js';
import { readJsonl } from './jsonl.js';
import { listMaterializedTasks } from './queries.js';
import { syncLedgerFromDisk } from './sync.js';

export interface CompactionReport {
  archivedMilestones: string[];
  archivedTasks: number;
  archivedEvents: number;
  remainingEvents: number;
  archiveFiles: string[];
}

/**
 * Compact closed milestones into `.itiha/board/archive/<milestone>.events.jsonl`
 * while keeping active/open events lean in `tasks.events.jsonl`.
 * Historical events remain preserved in Git and SQLite `board_events`.
 */
export function compactBoard(
  paths: ItihaPaths,
  db: StorageAdapter,
  opts: { milestone?: string } = {},
): CompactionReport {
  return withWriteLock(paths.lockFile, () => {
    const tasks = listMaterializedTasks(db);
    const byMilestone = new Map<string, typeof tasks>();

    for (const t of tasks) {
      if (!t.milestone) continue;
      if (opts.milestone && t.milestone !== opts.milestone) continue;
      const arr = byMilestone.get(t.milestone) ?? [];
      arr.push(t);
      byMilestone.set(t.milestone, arr);
    }

    const closedMilestones: string[] = [];
    const compactTaskIds = new Set<string>();
    for (const [ms, msTasks] of byMilestone.entries()) {
      const allClosed = msTasks.every((t) => t.status === 'done' || t.status === 'cancelled');
      if (allClosed && msTasks.length > 0) {
        closedMilestones.push(ms);
        for (const t of msTasks) compactTaskIds.add(t.task_id);
      }
    }

    if (closedMilestones.length === 0) {
      return {
        archivedMilestones: [],
        archivedTasks: 0,
        archivedEvents: 0,
        remainingEvents: readJsonl(paths.eventsFile, BoardEventSchema).items.length,
        archiveFiles: [],
      };
    }

    const { items: allEvents } = readJsonl(paths.eventsFile, BoardEventSchema);
    const taskToMs = new Map(tasks.map((t) => [t.task_id, t.milestone ?? 'archive']));

    const archiveBuckets = new Map<string, BoardEvent[]>();
    const kept: BoardEvent[] = [];

    for (const ev of allEvents) {
      if (compactTaskIds.has(ev.task_id)) {
        const ms = taskToMs.get(ev.task_id) ?? 'archive';
        const bucket = archiveBuckets.get(ms) ?? [];
        bucket.push(ev);
        archiveBuckets.set(ms, bucket);
      } else {
        kept.push(ev);
      }
    }

    mkdirSync(paths.archiveDir, { recursive: true });
    const archiveFiles: string[] = [];
    let archivedEvents = 0;

    for (const [ms, events] of archiveBuckets.entries()) {
      const safeName = ms.replace(/[^A-Za-z0-9._-]/g, '_');
      const archPath = join(paths.archiveDir, `${safeName}.events.jsonl`);
      const existing = existsSync(archPath) ? readFileSync(archPath, 'utf8') : '';
      const payload = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
      writeFileSync(archPath, existing ? `${existing.trimEnd()}\n${payload}` : payload, 'utf8');
      archiveFiles.push(`board/archive/${safeName}.events.jsonl`);
      archivedEvents += events.length;
    }

    // Rewrite lean tasks.events.jsonl containing only uncompacted tasks
    const nextContent = kept.length ? kept.map((e) => JSON.stringify(e)).join('\n') + '\n' : '';
    writeFileSync(paths.eventsFile, nextContent, 'utf8');

    syncLedgerFromDisk(paths, db);

    return {
      archivedMilestones: closedMilestones.sort(),
      archivedTasks: compactTaskIds.size,
      archivedEvents,
      remainingEvents: kept.length,
      archiveFiles,
    };
  });
}
