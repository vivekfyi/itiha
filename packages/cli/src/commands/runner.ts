import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  appendJsonl,
  applyBoardEvent,
  getItihaPaths,
  listRuns,
  newEventId,
  openItihaDb,
  revertCommit,
  runAutonomousLoop,
  syncLedgerFromDisk,
  writeStateSnapshot,
  type RunOptions,
} from '@itiha/core';

export async function runRunnerCommand(opts: {
  repo?: string;
  dryRun?: boolean;
  maxTasks?: number;
  maxCostUsd?: number;
  execCmd?: string;
  baseBranch?: string;
} & Pick<RunOptions, 'skipBackoffSleep'>) {
  const paths = getItihaPaths(resolve(opts.repo ?? process.cwd()));
  if (!existsSync(paths.ledgerDir)) {
    throw new Error(`No .itiha/ directory found in ${paths.repoRoot}. Run \`itiha init\` first.`);
  }
  const db = openItihaDb(paths.dbFile);
  try {
    return await runAutonomousLoop(paths, db, opts);
  } finally {
    db.close();
  }
}

export function runRevertCommand(opts: { repo?: string; taskId: string }) {
  const paths = getItihaPaths(resolve(opts.repo ?? process.cwd()));
  if (!existsSync(paths.ledgerDir)) {
    throw new Error(`No .itiha/ directory found in ${paths.repoRoot}. Run \`itiha init\` first.`);
  }
  const db = openItihaDb(paths.dbFile);
  try {
    syncLedgerFromDisk(paths, db);
    const runs = listRuns(db, { taskId: opts.taskId, status: 'passed', limit: 10 });
    const withSha = runs.find((r) => Boolean(r.commit_sha));
    if (!withSha?.commit_sha) {
      throw new Error(`No passing run with commit_sha found for ${opts.taskId}.`);
    }
    const res = revertCommit(paths.repoRoot, withSha.commit_sha);
    if (!res.ok) {
      throw new Error(`Revert failed for ${opts.taskId} (${withSha.commit_sha}): ${res.error}`);
    }
    const ev = {
      event_id: newEventId(),
      ts: new Date().toISOString(),
      task_id: opts.taskId,
      actor: { type: 'human' as const },
      op: 'set_status' as const,
      status: 'pending' as const,
      locked_by: null,
      reason: `Reverted commit ${withSha.commit_sha.slice(0, 7)} -> ${res.revertSha?.slice(0, 7)}`,
      override_human_owner: true,
    };
    appendJsonl(paths.eventsFile, ev, paths.lockFile);
    applyBoardEvent(db, ev);
    writeStateSnapshot(paths, db);
    return {
      taskId: opts.taskId,
      revertedSha: withSha.commit_sha,
      revertSha: res.revertSha,
    };
  } finally {
    db.close();
  }
}
