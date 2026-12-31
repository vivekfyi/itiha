import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  appendJsonl, getItihaPaths, getTaskById, loadConfig, newEventId, newRunId, openItihaDb,
  readJsonl, RunEntrySchema, scrubOptions, scrubText, syncLedgerFromDisk, withWriteLock,
  type RunEntry, type BoardEvent,
} from '@itiha/core';

interface Options {
  repo: string;
  task?: string;
  id?: string;
  agent?: string;
  status?: string;
  summary?: string;
  exitCode?: number;
  verifyCmd?: string;
  commit?: string;
}

// Append lifecycle records with the same ID. Replay upserts the completed
// record, so concurrent sessions cannot double-count a run.
export function recordRun(action: 'start' | 'finish', opts: Options) {
  const paths = getItihaPaths(opts.repo);
  if (!existsSync(paths.configFile)) throw new Error('Run itiha init first.');
  return withWriteLock(paths.lockFile, () => {
    const db = openItihaDb(paths.dbFile);
    try {
      const report = syncLedgerFromDisk(paths, db, false);
      if (report.errors.length) throw new Error('Resolve ledger errors before recording a run.');
      const config = loadConfig(paths.configFile);
      const clean = (text: string) => scrubText(text, scrubOptions(config)).text;
      const now = new Date().toISOString();
      const latest = new Map(readJsonl(paths.indexFile, RunEntrySchema).items.map(r => [r.run_id, r]));
      const running = [...latest.values()].filter(r => r.status === 'running' && r.raw_meta?.source === 'itiha-cli');
      let entry: RunEntry;
      if (action === 'start') {
        const task = getTaskById(db, opts.task!);
        if (!task || task.owner.type === 'human' || task.type === 'checkpoint' || task.locked_by ||
            (!task.is_ready && task.status !== 'in_progress')) throw new Error('Task unavailable or human-owned.');
        if (running.some(r => r.task_id === task.task_id)) throw new Error('Task already has an open run.');
        entry = RunEntrySchema.parse({
          run_id: newRunId(), task_id: task.task_id, ts_start: now, ts_end: now, duration_ms: 0,
          agent: opts.agent ?? 'custom', status: 'running', summary: 'Run started',
          raw_meta: { source: 'itiha-cli' },
        });
        if (task.status === 'pending') {
          const event: BoardEvent = {
            event_id: newEventId(), ts: now, task_id: task.task_id, op: 'set_status',
            actor: { type: 'agent' }, status: 'in_progress', override_human_owner: false,
          };
          appendJsonl(paths.eventsFile, event);
        }
      } else {
        const matches = running.filter(r => !opts.id || r.run_id === opts.id);
        const run = matches[0];
        if (!run || matches.length !== 1) throw new Error('Specify exactly one open run with --id.');
        if (!['passed', 'failed', 'halted'].includes(opts.status ?? '')) throw new Error('Invalid finish status.');
        if (opts.exitCode !== undefined && (!Number.isInteger(opts.exitCode) ||
            (opts.status === 'passed' && opts.exitCode !== 0))) throw new Error('Invalid verification exit code.');
        if (opts.commit && !/^[a-f0-9]{7,40}$/i.test(opts.commit)) throw new Error('Invalid commit SHA.');
        entry = RunEntrySchema.parse({
          ...run, ts_end: now, duration_ms: Math.max(0, Date.now() - Date.parse(run.ts_start)),
          status: opts.status, summary: clean(opts.summary || `Run ${opts.status}`),
          verify_cmd: opts.verifyCmd ? clean(opts.verifyCmd) : undefined,
          verify_exit_code: opts.exitCode, commit_sha: opts.commit,
        });
      }
      appendJsonl(paths.indexFile, entry);
      syncLedgerFromDisk(paths, db);
      return entry;
    } finally {
      db.close();
    }
  });
}

// A shell-free hook for CI and agents. Stream output directly to the caller;
// never save environment variables, arguments or command output in Git.
export function recordCommand(opts: Options, argv: string[]) {
  if (!argv[0]) throw new Error('Supply a verification command after --');
  const run = recordRun('start', opts);
  const result = spawnSync(argv[0], argv.slice(1), { cwd: opts.repo, stdio: 'inherit' });
  const exitCode = result.status ?? 1;
  recordRun('finish', {
    repo: opts.repo, id: run.run_id, exitCode,
    status: result.signal || result.error ? 'halted' : exitCode ? 'failed' : 'passed',
    summary: opts.summary, verifyCmd: argv[0],
  });
  if (result.error) throw result.error;
  return exitCode;
}
