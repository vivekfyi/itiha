import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { watch as chokidarWatch } from 'chokidar';
import {
  DEFAULT_ADAPTERS,
  getItihaPaths,
  ingestAllNativeLogs,
  ingestNativeLogFile,
  openItihaDb,
  syncLedgerFromDisk,
  type BackfillReport,
  type SyncReport,
} from '@itiha/core';

export function runIngest(opts: {
  repo?: string;
  forceAll?: boolean;
} = {}): { backfill: BackfillReport; sync: SyncReport } {
  const paths = getItihaPaths(resolve(opts.repo ?? process.cwd()));
  if (!existsSync(paths.ledgerDir)) {
    throw new Error(`No .itiha/ directory found in ${paths.repoRoot}. Run \`itiha init\` first.`);
  }
  const db = openItihaDb(paths.dbFile);
  try {
    const sync = syncLedgerFromDisk(paths, db);
    const backfill = ingestAllNativeLogs(paths, db, { forceRepoMatch: opts.forceAll });
    return { backfill, sync };
  } finally {
    db.close();
  }
}

export function runWatch(opts: { repo?: string; log?: (msg: string) => void } = {}): {
  close: () => Promise<void>;
} {
  const log = opts.log ?? ((m: string) => process.stderr.write(`[itiha watch] ${m}\n`));
  const paths = getItihaPaths(resolve(opts.repo ?? process.cwd()));
  if (!existsSync(paths.ledgerDir)) {
    throw new Error(`No .itiha/ directory found in ${paths.repoRoot}. Run \`itiha init\` first.`);
  }

  const db = openItihaDb(paths.dbFile);
  const initialSync = syncLedgerFromDisk(paths, db);
  const initialBackfill = ingestAllNativeLogs(paths, db);
  log(
    `initial sync: ${initialSync.runsIndexed} runs, ${initialSync.decisionsIndexed} ADRs, ${initialSync.boardEventsApplied} board events | ingested ${initialBackfill.filesIngested} log(s) (${initialBackfill.redactions} secret redactions)`,
  );

  let ledgerTimer: NodeJS.Timeout | null = null;
  const scheduleLedgerSync = () => {
    if (ledgerTimer) clearTimeout(ledgerTimer);
    ledgerTimer = setTimeout(() => {
      try {
        const rep = syncLedgerFromDisk(paths, db);
        log(
          `synced ledger: ${rep.runsIndexed} runs, ${rep.decisionsIndexed} ADRs, ${rep.postmortemsIndexed} postmortems`,
        );
      } catch (err) {
        log(`sync error: ${(err as Error).message}`);
      }
    }, 300);
  };

  const ledgerWatcher = chokidarWatch(
    [paths.indexFile, paths.decisionsDir, paths.postmortemsDir, paths.eventsFile, paths.visionFile],
    { ignoreInitial: true },
  );
  ledgerWatcher.on('all', scheduleLedgerSync);

  const home = homedir();
  const nativeWatchers = DEFAULT_ADAPTERS.flatMap((adapter) => {
    const existingDirs = adapter.getDefaultDirs(home).filter((d) => existsSync(d));
    if (existingDirs.length === 0) return [];
    const w = chokidarWatch(existingDirs, { ignoreInitial: true });
    const timers = new Map<string, NodeJS.Timeout>();
    const onChange = (filePath: string) => {
      if (!adapter.matchesFile(filePath)) return;
      const prev = timers.get(filePath);
      if (prev) clearTimeout(prev);
      timers.set(
        filePath,
        setTimeout(() => {
          timers.delete(filePath);
          try {
            const res = ingestNativeLogFile(filePath, adapter, paths, db);
            if (res.ingested) {
              log(
                `ingested ${adapter.label}: +${res.eventsAdded} events (${res.redactions} redactions) -> ${res.runId}`,
              );
            }
          } catch (err) {
            log(`ingest error (${filePath}): ${(err as Error).message}`);
          }
        }, 300),
      );
    };
    w.on('add', onChange);
    w.on('change', onChange);
    return [w];
  });

  log(`watching ${paths.ledgerDir} and ${nativeWatchers.length} native log source(s)`);

  return {
    async close() {
      if (ledgerTimer) clearTimeout(ledgerTimer);
      await ledgerWatcher.close();
      await Promise.all(nativeWatchers.map((w) => w.close()));
      db.close();
    },
  };
}
