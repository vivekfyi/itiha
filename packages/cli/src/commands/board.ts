import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  appendJsonl,
  applyBoardEvent,
  collectCrossRepoDoneIds,
  compactBoard,
  formatTaskId,
  getItihaPaths,
  getNextTaskSeq,
  listDecisions,
  listMaterializedTasks,
  loadConfig,
  newEventId,
  openItihaDb,
  syncLedgerFromDisk,
  validateBoardDag,
  writeStateSnapshot,
  type BoardEvent,
} from '@itiha/core';

export function runBoardList(opts: {
  repo?: string;
  milestone?: string;
  ready?: boolean;
  status?: string;
}) {
  const paths = getItihaPaths(resolve(opts.repo ?? process.cwd()));
  if (!existsSync(paths.ledgerDir)) {
    throw new Error(`No .itiha/ directory found in ${paths.repoRoot}. Run \`itiha init\` first.`);
  }
  const db = openItihaDb(paths.dbFile);
  try {
    syncLedgerFromDisk(paths, db);
    return listMaterializedTasks(db, {
      milestone: opts.milestone,
      ready: opts.ready,
      status: opts.status as 'pending' | 'in_progress' | 'blocked' | 'done' | 'cancelled' | undefined,
    });
  } finally {
    db.close();
  }
}

export function runBoardCreate(opts: {
  repo?: string;
  title: string;
  description?: string;
  milestone?: string;
  owner?: 'human' | 'agent' | 'unassigned';
  type?: 'task' | 'checkpoint';
  dependsOn?: string[];
  checks?: string[];
  verifyCmd?: string;
}) {
  const paths = getItihaPaths(resolve(opts.repo ?? process.cwd()));
  const db = openItihaDb(paths.dbFile);
  try {
    syncLedgerFromDisk(paths, db);
    const cfg = loadConfig(paths.configFile);
    const taskId = formatTaskId(cfg.project_key, getNextTaskSeq(db, cfg.project_key));
    const ev: BoardEvent = {
      event_id: newEventId(),
      ts: new Date().toISOString(),
      task_id: taskId,
      actor: { type: 'human' },
      op: 'create_task',
      title: opts.title,
      description: opts.description ?? '',
      type: opts.type ?? 'task',
      milestone: opts.milestone,
      owner: { type: opts.owner ?? 'unassigned' },
      depends_on: opts.dependsOn ?? [],
      acceptance: { checks: opts.checks ?? [], verify_cmd: opts.verifyCmd },
    };
    appendJsonl(paths.eventsFile, ev, paths.lockFile);
    applyBoardEvent(db, ev);
    writeStateSnapshot(paths, db);
    return ev;
  } finally {
    db.close();
  }
}

export function runBoardValidate(repoRoot = process.cwd()) {
  const paths = getItihaPaths(resolve(repoRoot));
  const db = openItihaDb(paths.dbFile);
  try {
    syncLedgerFromDisk(paths, db);
    const cfg = loadConfig(paths.configFile);
    const tasks = listMaterializedTasks(db);
    const knownAdrs = new Set(listDecisions(db).map((d) => d.adr_id));
    const crossDone = collectCrossRepoDoneIds(undefined, paths.repoRoot);
    return validateBoardDag(tasks, knownAdrs, cfg.project_key, crossDone);
  } finally {
    db.close();
  }
}

export function runBoardCompact(opts: { repo?: string; milestone?: string } = {}) {
  const paths = getItihaPaths(resolve(opts.repo ?? process.cwd()));
  const db = openItihaDb(paths.dbFile);
  try {
    syncLedgerFromDisk(paths, db);
    return compactBoard(paths, db, { milestone: opts.milestone });
  } finally {
    db.close();
  }
}
