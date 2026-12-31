import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendJsonl,
  buildGlobalPulse,
  checkAllowedPaths,
  checkBudgets,
  classifyFailure,
  collectCrossRepoDoneIds,
  compactBoard,
  getEffectiveTaskControl,
  getItihaPaths,
  ItihaConfigSchema,
  newEventId,
  openItihaDb,
  pickNextTask,
  registerWorkspaceRepo,
  removeWorkspaceRepo,
  revertCommit,
  runAutonomousLoop,
  setRunnerControl,
  syncLedgerFromDisk,
  type BoardEvent,
  type MaterializedTask,
} from '../src/index.js';

function initGitRepo(dir: string, key: string) {
  const paths = getItihaPaths(dir, true);
  mkdirSync(paths.sessionsDir, { recursive: true });
  mkdirSync(paths.decisionsDir, { recursive: true });
  mkdirSync(paths.postmortemsDir, { recursive: true });
  mkdirSync(paths.boardDir, { recursive: true });
  writeFileSync(
    paths.configFile,
    JSON.stringify({ schema_version: 1, project_key: key, project_name: `Repo ${key}`, max_attempts: 3 }),
  );
  writeFileSync(
    paths.visionFile,
    `---\nproject_key: "${key}"\nname: "Repo ${key}"\n---\n\n# Vision\nTest repo`,
  );
  writeFileSync(join(dir, '.gitignore'), '.itiha/ledger.db*\n.itiha/board/state.json\n.worktrees/\n');
  writeFileSync(join(dir, 'README.md'), `# ${key}\n`);
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return paths;
}

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
};

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Milestone 4 — Autonomous runner, federation & reliability', () => {
  it('classifies transient infra failures separately from code_logic failures', () => {
    const rate = classifyFailure(1, 'Error: HTTP 429 rate limit exceeded', 1);
    expect(rate.errorClass).toBe('infra_transient');
    expect(rate.burnsRetryAttempt).toBe(false);
    expect(rate.backoffMs).toBeGreaterThan(0);

    const port = classifyFailure(1, 'listen EADDRINUSE: address already in use :::3000');
    expect(port.errorClass).toBe('infra_transient');

    const logic = classifyFailure(1, 'AssertionError: expected 2 to equal 3');
    expect(logic.errorClass).toBe('code_logic');
    expect(logic.burnsRetryAttempt).toBe(true);
  });

  it('enforces allowed_paths glob guard and budget caps', () => {
    const ok = checkAllowedPaths(['src/app.ts', '.itiha/index.jsonl'], ['src/**']);
    expect(ok.ok).toBe(true);

    const bad = checkAllowedPaths(['src/app.ts', 'package.json'], ['src/**']);
    expect(bad.ok).toBe(false);
    expect(bad.violations).toEqual(['package.json']);

    const cfg = ItihaConfigSchema.parse({ budgets: { max_cost_per_task_usd: 1.0 } });
    const fakeTask = {
      task_id: 'ITH-001',
      telemetry: { total_cost_usd: 1.25, total_duration_ms: 100 },
    } as MaterializedTask;
    const fakeState = { totals: { cost_usd: 1.25 } } as Parameters<typeof checkBudgets>[2];
    expect(checkBudgets(cfg, fakeTask, fakeState).ok).toBe(false);
  });

  it('picks unblocked tasks, respects checkpoints, and resolves cross-repo deps', () => {
    const mk = (id: string, deps: string[], type: 'task' | 'checkpoint' = 'task', owner: 'human' | 'agent' = 'agent'): MaterializedTask => ({
      task_id: id,
      title: id,
      description: '',
      type,
      status: 'pending',
      milestone: 'M1',
      owner: { type: owner },
      locked_by: null,
      branch: null,
      depends_on: deps,
      allowed_paths: null,
      acceptance: { checks: [] },
      run_ids: [],
      adr_ids: [],
      postmortem_paths: [],
      notes: [],
      updated_at: '',
      is_ready: false,
      telemetry: {
        run_count: 0,
        total_duration_ms: 0,
        total_tokens_in: 0,
        total_tokens_out: 0,
        total_tokens_cached: 0,
        total_cost_usd: 0,
        max_attempt: 0,
        agents_models: [],
      },
    });

    // Cross-repo dependency API-003 unblocks ITH-001
    const r1 = pickNextTask([mk('ITH-001', ['API-003'])], new Set(['API-003']));
    expect(r1.next?.task_id).toBe('ITH-001');

    // Checkpoint pauses autonomous flow when reached
    const r2 = pickNextTask([mk('ITH-002', [], 'checkpoint', 'human'), mk('ITH-003', ['ITH-002'])]);
    expect(r2.next).toBeNull();
    expect(r2.waitingOnCheckpoints.map((t) => t.task_id)).toEqual(['ITH-002']);
  });

  it('federates multiple repos via Global Pulse and compacts closed milestones', () => {
    const wsFile = join(makeTemp('itiha-ws-'), 'workspace.json');
    const repoA = makeTemp('itiha-a-');
    const repoB = makeTemp('itiha-b-');
    const pathsA = initGitRepo(repoA, 'AAA');
    const pathsB = initGitRepo(repoB, 'BBB');

    const evCreate: BoardEvent = {
      event_id: newEventId(),
      ts: '2026-12-31T08:00:00Z',
      task_id: 'AAA-001',
      actor: { type: 'human' },
      op: 'create_task',
      title: 'Done M1 item',
      description: '',
      type: 'task',
      milestone: 'M1',
      owner: { type: 'agent' },
      depends_on: [],
      acceptance: { checks: ['done'] },
    };
    const evDone: BoardEvent = {
      event_id: newEventId(),
      ts: '2026-12-31T08:01:00Z',
      task_id: 'AAA-001',
      actor: { type: 'agent' },
      op: 'set_status',
      status: 'done',
      override_human_owner: false,
    };
    const evOpen: BoardEvent = {
      event_id: newEventId(),
      ts: '2026-12-31T08:02:00Z',
      task_id: 'AAA-002',
      actor: { type: 'human' },
      op: 'create_task',
      title: 'Open M2 item',
      description: '',
      type: 'task',
      milestone: 'M2',
      owner: { type: 'unassigned' },
      depends_on: ['AAA-001'],
      acceptance: { checks: ['todo'] },
    };
    appendJsonl(pathsA.eventsFile, evCreate);
    appendJsonl(pathsA.eventsFile, evDone);
    appendJsonl(pathsA.eventsFile, evOpen);

    const dbA = openItihaDb(pathsA.dbFile);
    syncLedgerFromDisk(pathsA, dbA);
    const compact = compactBoard(pathsA, dbA, { milestone: 'M1' });
    expect(compact.archivedMilestones).toEqual(['M1']);
    expect(compact.archivedEvents).toBe(2);
    expect(compact.remainingEvents).toBe(1);
    expect(existsSync(join(pathsA.archiveDir, 'M1.events.jsonl'))).toBe(true);
    dbA.close();

    const dbB = openItihaDb(pathsB.dbFile);
    syncLedgerFromDisk(pathsB, dbB);
    dbB.close();

    registerWorkspaceRepo(repoA, wsFile);
    registerWorkspaceRepo(repoB, wsFile);

    const pulse = buildGlobalPulse(wsFile);
    expect(pulse.repo_count).toBe(2);
    expect(pulse.strategy).toBe('attach');
    expect(pulse.totals.done).toBe(1);
    expect(collectCrossRepoDoneIds(wsFile, repoB).has('AAA-001')).toBe(true);

    expect(removeWorkspaceRepo('BBB', wsFile)).toBe(true);
    expect(buildGlobalPulse(wsFile).repo_count).toBe(1);
  });

  it('runs autonomous loop end-to-end: merges passing task, quarantines 3-attempt failure, supports HITL pause and revert', async () => {
    const repo = makeTemp('itiha-run-');
    const paths = initGitRepo(repo, 'RUN');

    const tPass: BoardEvent = {
      event_id: newEventId(),
      ts: '2026-12-31T08:00:00Z',
      task_id: 'RUN-001',
      actor: { type: 'human' },
      op: 'create_task',
      title: 'Create hello file',
      description: 'Write hello.txt',
      type: 'task',
      owner: { type: 'agent' },
      depends_on: [],
      acceptance: { checks: ['hello.txt exists'], verify_cmd: 'node -e "process.exit(0)"' },
    };
    const tFail: BoardEvent = {
      event_id: newEventId(),
      ts: '2026-12-31T08:01:00Z',
      task_id: 'RUN-002',
      actor: { type: 'human' },
      op: 'create_task',
      title: 'Always fails verification',
      description: '',
      type: 'task',
      owner: { type: 'agent' },
      depends_on: [],
      acceptance: { checks: ['passes'], verify_cmd: 'node -e "console.error(\'AssertionError\'); process.exit(1)"' },
    };

    appendJsonl(paths.eventsFile, tPass);
    appendJsonl(paths.eventsFile, tFail);

    // HITL control check
    setRunnerControl(paths, 'pause', 'RUN-002');
    expect(getEffectiveTaskControl(paths, 'RUN-002')).toBe('paused');
    setRunnerControl(paths, 'resume', 'RUN-002');
    expect(getEffectiveTaskControl(paths, 'RUN-002')).toBe('running');

    const db = openItihaDb(paths.dbFile);
    try {
      const report = await runAutonomousLoop(paths, db, {
        execCmd: `node -e "const fs=require('fs'); if (process.env.ITIHA_TASK_ID==='RUN-001') fs.writeFileSync('hello.txt','hi');"`,
        skipBackoffSleep: true,
        log: () => {},
      });

      expect(report.completed).toEqual(['RUN-001']);
      expect(report.blocked).toEqual(['RUN-002']);
      expect(existsSync(join(repo, 'hello.txt'))).toBe(true);

      // Quarantine branch created for failed task
      const branches = execFileSync('git', ['branch', '--list'], { cwd: repo, encoding: 'utf8' });
      expect(branches).toContain('itiha/blocked/RUN-002');

      // Revert RUN-001 cleanly using commit SHA from index.jsonl
      const indexText = readFileSync(paths.indexFile, 'utf8');
      const lines = indexText.trim().split('\n').map((l) => JSON.parse(l) as { task_id: string; status: string; commit_sha?: string });
      const passedRun = lines.find((l) => l.task_id === 'RUN-001' && l.status === 'passed');
      expect(passedRun?.commit_sha).toBeTruthy();
      const rev = revertCommit(repo, passedRun!.commit_sha!);
      expect(rev.ok).toBe(true);
      expect(existsSync(join(repo, 'hello.txt'))).toBe(false);
    } finally {
      db.close();
    }
  });
});
