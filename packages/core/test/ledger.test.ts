import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendJsonl,
  claudeCodeAdapter,
  codexAdapter,
  cursorAdapter,
  getItihaPaths,
  ingestAllNativeLogs,
  listMaterializedTasks,
  newEventId,
  openItihaDb,
  searchAllFts,
  syncLedgerFromDisk,
  validateBoardDag,
  type BoardEvent,
  type RunEntry,
} from '../src/index.js';

describe('dual-ledger SQLite, FTS5, board, and native ingestion', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'itiha-core-'));
    const paths = getItihaPaths(root, true);
    mkdirSync(paths.sessionsDir, { recursive: true });
    mkdirSync(paths.decisionsDir, { recursive: true });
    mkdirSync(paths.postmortemsDir, { recursive: true });
    mkdirSync(paths.boardDir, { recursive: true });
    writeFileSync(
      paths.configFile,
      JSON.stringify({ schema_version: 1, project_key: 'ITH', project_name: 'TestApp' }),
    );
    writeFileSync(
      paths.visionFile,
      `---\nproject_key: "ITH"\nname: "TestApp"\ngoals:\n  - Ship safely\n---\n\n# Vision\nHello`,
    );
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('replays append-only events idempotently and rolls up run telemetry', () => {
    const paths = getItihaPaths(root);
    const ev1: BoardEvent = {
      event_id: newEventId(),
      ts: '2026-12-31T08:00:00Z',
      task_id: 'ITH-001',
      actor: { type: 'human' },
      op: 'create_task',
      title: 'Scaffold repo',
      description: 'Setup workspace',
      type: 'task',
      milestone: 'M1',
      owner: { type: 'agent' },
      depends_on: [],
      acceptance: { checks: ['build passes'], verify_cmd: 'pnpm build' },
    };
    const ev2: BoardEvent = {
      event_id: newEventId(),
      ts: '2026-12-31T08:01:00Z',
      task_id: 'ITH-002',
      actor: { type: 'human' },
      op: 'create_task',
      title: 'Write scrubber',
      description: '',
      type: 'task',
      milestone: 'M1',
      owner: { type: 'unassigned' },
      depends_on: ['ITH-001'],
      acceptance: { checks: ['secrets redacted'] },
    };
    const run: RunEntry = {
      schema_version: 1,
      run_id: 'run_01TEST',
      ts_start: '2026-12-31T08:02:00Z',
      ts_end: '2026-12-31T08:03:00Z',
      duration_ms: 60000,
      task_id: 'ITH-001',
      agent: 'claude-code',
      model: 'claude-sonnet-4-5',
      attempt: 1,
      error_class: 'none',
      status: 'passed',
      summary: 'Scaffolded monorepo',
      files_changed: ['package.json'],
      adr_ids: [],
      tokens: { input: 1000, output: 500, cached: 200 },
      estimated_cost_usd: 0.042,
    };

    appendJsonl(paths.eventsFile, ev1);
    appendJsonl(paths.eventsFile, ev2);
    appendJsonl(paths.indexFile, run);

    writeFileSync(
      join(paths.decisionsDir, '0001-sqlite-wal.md'),
      `---\nid: "0001"\nstatus: accepted\ndomain: storage\n---\n\n# Use SQLite WAL\nWe use FTS5 for sub-ms search.`,
    );

    const db = openItihaDb(paths.dbFile);
    try {
      const r1 = syncLedgerFromDisk(paths, db);
      expect(r1.boardEventsApplied).toBe(2);
      expect(r1.runsIndexed).toBe(1);
      expect(r1.decisionsIndexed).toBe(1);

      // Re-sync is idempotent
      const r2 = syncLedgerFromDisk(paths, db);
      expect(r2.boardEventsApplied).toBe(0);

      const tasks = listMaterializedTasks(db);
      const t1 = tasks.find((t) => t.task_id === 'ITH-001')!;
      const t2 = tasks.find((t) => t.task_id === 'ITH-002')!;
      expect(t1.is_ready).toBe(true);
      expect(t2.is_ready).toBe(false); // depends on ITH-001
      expect(t1.telemetry.total_duration_ms).toBe(60000);
      expect(t1.telemetry.total_tokens_in).toBe(1000);
      expect(t1.telemetry.total_cost_usd).toBeCloseTo(0.042);

      // FTS5 search
      const hits = searchAllFts(db, 'FTS5');
      expect(hits.length).toBe(1);
      expect(hits[0]?.kind).toBe('decision');
    } finally {
      db.close();
    }
  });

  it('detects circular dependencies in DAG validator', () => {
    const res = validateBoardDag(
      [
        { task_id: 'ITH-001', depends_on: ['ITH-002'], acceptance: { checks: ['a'] }, adr_ids: [] },
        { task_id: 'ITH-002', depends_on: ['ITH-001'], acceptance: { checks: ['b'] }, adr_ids: [] },
      ],
      new Set(),
      'ITH',
    );
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('Circular dependency'))).toBe(true);
  });

  it('ingests Claude Code, Codex, and Cursor logs with repo filtering and secret scrubbing', () => {
    const paths = getItihaPaths(root);
    const logsDir = mkdtempSync(join(tmpdir(), 'itiha-logs-'));
    try {
      const fakeSecret = ['ghp', 'ABCDEFGH1234567890ijklmnopqrstuv'].join('_');
      const claudeDir = join(logsDir, 'claude');
      const codexDir = join(logsDir, 'codex');
      const cursorDir = join(logsDir, 'cursor');
      mkdirSync(claudeDir, { recursive: true });
      mkdirSync(codexDir, { recursive: true });
      mkdirSync(cursorDir, { recursive: true });

      writeFileSync(
        join(claudeDir, 's1.jsonl'),
        [
          JSON.stringify({
            type: 'user',
            cwd: root,
            timestamp: '2026-12-31T08:00:00Z',
            message: { content: `Please fix auth using token ${fakeSecret}` },
          }),
          JSON.stringify({
            type: 'assistant',
            cwd: root,
            timestamp: '2026-12-31T08:00:05Z',
            message: {
              model: 'claude-sonnet-4-5',
              usage: { input_tokens: 120, output_tokens: 45 },
              content: [{ type: 'text', text: 'Updated auth handler cleanly.' }],
            },
          }),
        ].join('\n'),
      );

      writeFileSync(
        join(codexDir, 'c1.jsonl'),
        [
          JSON.stringify({ type: 'session_meta', timestamp: '2026-12-31T08:01:00Z', payload: { cwd: root, model: 'o4-mini' } }),
          JSON.stringify({ type: 'response_item', timestamp: '2026-12-31T08:01:02Z', payload: { role: 'user', content: 'Run tests' } }),
        ].join('\n'),
      );

      // Unowned repo log should be ignored
      writeFileSync(
        join(cursorDir, 'other.jsonl'),
        JSON.stringify({ role: 'user', workspace: '/some/other/repo', content: 'ignore me' }),
      );

      const db = openItihaDb(paths.dbFile);
      try {
        const rep = ingestAllNativeLogs(paths, db, {
          extraDirs: [
            { adapter: claudeCodeAdapter, dir: claudeDir },
            { adapter: codexAdapter, dir: codexDir },
            { adapter: cursorAdapter, dir: cursorDir },
          ],
        });
        expect(rep.filesIngested).toBe(2);
        expect(rep.redactions).toBeGreaterThanOrEqual(1);

        // Secret must NEVER appear anywhere in SQLite FTS5
        const secretSearch = searchAllFts(db, fakeSecret);
        expect(secretSearch.length).toBe(0);

        const authSearch = searchAllFts(db, 'Updated auth');
        expect(authSearch.length).toBe(1);
      } finally {
        db.close();
      }
    } finally {
      rmSync(logsDir, { recursive: true, force: true });
    }
  });
});
