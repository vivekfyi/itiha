import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StorageAdapter } from '../storage/adapter.js';
import type { ItihaPaths } from '../ledger/paths.js';
import { appendJsonl } from '../ledger/jsonl.js';
import { newEventId, newRunId } from '../ledger/ids.js';
import { loadConfig, parseVisionFile, writePostmortemFile } from '../ledger/markdown.js';
import {
  applyBoardEvent,
  computeProjectState,
  listDecisions,
  listMaterializedTasks,
} from '../ledger/queries.js';
import { syncLedgerFromDisk, writeStateSnapshot } from '../ledger/sync.js';
import { scrubText } from '../scrubber/index.js';
import { collectCrossRepoDoneIds } from '../workspace/index.js';
import type { BoardEvent, RunEntry } from '../schemas/index.js';
import { classifyFailure } from './classifier.js';
import { checkAllowedPaths, checkBudgets } from './guards.js';
import { getEffectiveTaskControl } from './control.js';
import { pickNextTask } from './picker.js';
import { buildScopedTaskContext } from './context.js';
import {
  commitAllChanges,
  createTaskWorktree,
  getChangedFiles,
  getDefaultBranch,
  mergeTaskWorktree,
  quarantineTaskBranch,
  removeTaskWorktree,
} from './worktree.js';
import { emitAlert } from './alerts.js';

export interface RunOptions {
  dryRun?: boolean;
  maxTasks?: number;
  maxCostUsd?: number;
  execCmd?: string;
  baseBranch?: string;
  log?: (msg: string) => void;
  /** Skip actual backoff sleep in unit tests */
  skipBackoffSleep?: boolean;
}

export interface RunReport {
  executed: string[];
  completed: string[];
  blocked: string[];
  paused: string[];
  waitingCheckpoints: string[];
  dryRunPlan: Array<{ task_id: string; title: string; verify_cmd?: string }>;
}

function defaultExec(cwd: string, cmd: string, env: Record<string, string> = {}) {
  const res = spawnSync(cmd, {
    cwd,
    shell: true,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return {
    exitCode: res.status ?? 1,
    output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim(),
  };
}

function recordEvent(paths: ItihaPaths, db: StorageAdapter, ev: BoardEvent) {
  appendJsonl(paths.eventsFile, ev, paths.lockFile);
  applyBoardEvent(db, ev);
  writeStateSnapshot(paths, db);
}

export async function runAutonomousLoop(
  paths: ItihaPaths,
  db: StorageAdapter,
  opts: RunOptions = {},
): Promise<RunReport> {
  const log = opts.log ?? ((m: string) => process.stderr.write(`[itiha run] ${m}\n`));
  const cfg = loadConfig(paths.configFile);
  const vision = parseVisionFile(paths.visionFile, cfg.project_key, cfg.project_name);
  const baseBranch = opts.baseBranch ?? getDefaultBranch(paths.repoRoot);
  const externalDone = collectCrossRepoDoneIds(undefined, paths.repoRoot);

  const report: RunReport = {
    executed: [],
    completed: [],
    blocked: [],
    paused: [],
    waitingCheckpoints: [],
    dryRunPlan: [],
  };

  syncLedgerFromDisk(paths, db);
  const skipped = new Set<string>();
  const maxTasks = opts.maxTasks ?? 50;

  while (report.executed.length < maxTasks) {
    const tasks = listMaterializedTasks(db);
    const pick = pickNextTask(tasks, externalDone, skipped);

    if (pick.waitingOnCheckpoints.length > 0 && !pick.next) {
      for (const cp of pick.waitingOnCheckpoints) {
        report.waitingCheckpoints.push(cp.task_id);
        await emitAlert(
          {
            event: 'checkpoint_reached',
            project_key: cfg.project_key,
            task_id: cp.task_id,
            message: `Human checkpoint awaiting sign-off: ${cp.title}`,
            ts: new Date().toISOString(),
          },
          { webhookUrl: cfg.alerts.webhook_url, log },
        );
      }
      break;
    }

    if (!pick.next) {
      if (report.completed.length > 0 && report.blocked.length === 0) {
        await emitAlert(
          {
            event: 'project_completed',
            project_key: cfg.project_key,
            message: `Completed ${report.completed.length} task(s).`,
            ts: new Date().toISOString(),
          },
          { webhookUrl: cfg.alerts.webhook_url, log },
        );
      }
      break;
    }

    const task = pick.next;

    // HITL control check
    const ctrl = getEffectiveTaskControl(paths, task.task_id);
    if (ctrl === 'cancelled') {
      log(`stopping: runner/task cancelled (${task.task_id})`);
      break;
    }
    if (ctrl === 'paused') {
      report.paused.push(task.task_id);
      skipped.add(task.task_id);
      log(`paused: ${task.task_id}`);
      continue;
    }

    // Budget circuit breaker
    const state = computeProjectState(db, vision.project_key, vision.name);
    const budget = checkBudgets(cfg, task, state, opts.maxCostUsd);
    if (!budget.ok) {
      report.paused.push(task.task_id);
      await emitAlert(
        {
          event: 'budget_paused',
          project_key: cfg.project_key,
          task_id: task.task_id,
          message: budget.reason ?? 'Budget cap exceeded',
          ts: new Date().toISOString(),
        },
        { webhookUrl: cfg.alerts.webhook_url, log },
      );
      break;
    }

    if (opts.dryRun) {
      report.dryRunPlan.push({
        task_id: task.task_id,
        title: task.title,
        verify_cmd: task.acceptance.verify_cmd ?? cfg.verify_cmd,
      });
      skipped.add(task.task_id);
      report.executed.push(task.task_id);
      continue;
    }

    report.executed.push(task.task_id);
    const decisions = listDecisions(db);
    const wt = createTaskWorktree(paths.repoRoot, task.task_id, cfg.branch_prefix, baseBranch);
    log(`claimed ${task.task_id} in worktree ${wt.worktreePath} (${wt.branch})`);

    recordEvent(paths, db, {
      event_id: newEventId(),
      ts: new Date().toISOString(),
      task_id: task.task_id,
      actor: { type: 'agent' },
      op: 'set_status',
      status: 'in_progress',
      locked_by: `runner:${process.pid}`,
      branch: wt.branch,
      override_human_owner: false,
    });

    const verifyCmd = task.acceptance.verify_cmd ?? cfg.verify_cmd;
    let attempt = 1;
    let transientRetries = 0;
    let lastVerifyOutput = '';
    let taskFinished = false;

    while (!taskFinished && attempt <= cfg.max_attempts) {
      const midCtrl = getEffectiveTaskControl(paths, task.task_id);
      if (midCtrl !== 'running') {
        report.paused.push(task.task_id);
        recordEvent(paths, db, {
          event_id: newEventId(),
          ts: new Date().toISOString(),
          task_id: task.task_id,
          actor: { type: 'human' },
          op: 'set_status',
          status: 'pending',
          locked_by: null,
          reason: `Runner ${midCtrl}`,
          override_human_owner: false,
        });
        break;
      }

      const startMs = Date.now();
      const tsStart = new Date(startMs).toISOString();
      const runId = newRunId();
      const promptPath = join(wt.worktreePath, '.itiha-task-prompt.md');
      const contextMd = buildScopedTaskContext(task, vision, decisions, attempt, lastVerifyOutput);
      writeFileSync(promptPath, contextMd, 'utf8');

      // 1. Optional pluggable agent executor
      if (opts.execCmd) {
        log(`attempt ${attempt}/${cfg.max_attempts}: executing agent hook for ${task.task_id}`);
        defaultExec(wt.worktreePath, opts.execCmd, {
          ITIHA_TASK_ID: task.task_id,
          ITIHA_WORKTREE: wt.worktreePath,
          ITIHA_BRANCH: wt.branch,
          ITIHA_PROMPT_FILE: promptPath,
          ITIHA_ATTEMPT: String(attempt),
        });
      }

      // 2. Blast-radius allowed_paths guard
      const changed = getChangedFiles(wt.worktreePath, baseBranch).filter(
        (f) => !f.endsWith('.itiha-task-prompt.md'),
      );
      const scopeCheck = checkAllowedPaths(changed, task.allowed_paths ?? cfg.allowed_paths);
      if (!scopeCheck.ok) {
        const msg = `Scope guard violation: edited outside allowed_paths: ${scopeCheck.violations.join(', ')}`;
        log(msg);
        quarantineTaskBranch(paths.repoRoot, wt.worktreePath, wt.quarantineBranch, task.task_id);
        const pmPath = writePostmortemFile(paths.postmortemsDir, {
          taskId: task.task_id,
          runId,
          title: `${task.task_id} scope violation`,
          rootCause: msg,
        });
        appendJsonl(paths.indexFile, {
          schema_version: 1,
          run_id: runId,
          ts_start: tsStart,
          ts_end: new Date().toISOString(),
          duration_ms: Date.now() - startMs,
          task_id: task.task_id,
          agent: 'custom',
          model: 'runner',
          attempt,
          error_class: 'scope_violation',
          status: 'halted',
          summary: msg.slice(0, 500),
          files_changed: changed,
          branch: wt.quarantineBranch,
          postmortem_path: pmPath,
          adr_ids: [],
        } satisfies RunEntry);
        recordEvent(paths, db, {
          event_id: newEventId(),
          ts: new Date().toISOString(),
          task_id: task.task_id,
          actor: { type: 'agent' },
          op: 'set_status',
          status: 'blocked',
          locked_by: null,
          reason: msg,
          override_human_owner: false,
        });
        report.blocked.push(task.task_id);
        await emitAlert(
          { event: 'task_blocked', project_key: cfg.project_key, task_id: task.task_id, message: msg, ts: new Date().toISOString() },
          { webhookUrl: cfg.alerts.webhook_url, log },
        );
        taskFinished = true;
        break;
      }

      // 3. Deterministic verify_cmd gate
      const verifyRes = verifyCmd
        ? defaultExec(wt.worktreePath, verifyCmd)
        : { exitCode: 0, output: 'No verify_cmd configured.' };
      lastVerifyOutput = scrubText(verifyRes.output).text;

      const classification = classifyFailure(verifyRes.exitCode, verifyRes.output, transientRetries);
      const durationMs = Date.now() - startMs;

      if (classification.errorClass === 'none') {
        const sha = commitAllChanges(wt.worktreePath, `feat(${task.task_id}): ${task.title}`);
        const merge = mergeTaskWorktree(
          paths.repoRoot,
          wt.worktreePath,
          wt.branch,
          baseBranch,
          verifyCmd,
          (cwd, cmd) => defaultExec(cwd, cmd),
        );

        const runEntry: RunEntry = {
          schema_version: 1,
          run_id: runId,
          ts_start: tsStart,
          ts_end: new Date().toISOString(),
          duration_ms: durationMs,
          task_id: task.task_id,
          agent: 'custom',
          model: 'runner',
          attempt,
          error_class: 'none',
          status: merge.merged ? 'passed' : 'failed',
          verify_cmd: verifyCmd,
          verify_exit_code: merge.merged ? 0 : 1,
          summary: merge.merged
            ? `Verified & merged ${task.task_id} onto ${baseBranch}`
            : (merge.reason ?? 'Merge queue failed'),
          files_changed: changed,
          commit_sha: merge.commitSha ?? sha ?? undefined,
          branch: wt.branch,
          adr_ids: [],
        };
        appendJsonl(paths.indexFile, runEntry, paths.lockFile);
        recordEvent(paths, db, {
          event_id: newEventId(),
          ts: new Date().toISOString(),
          task_id: task.task_id,
          actor: { type: 'agent' },
          op: 'link_run',
          run_id: runId,
        });

        if (merge.merged) {
          recordEvent(paths, db, {
            event_id: newEventId(),
            ts: new Date().toISOString(),
            task_id: task.task_id,
            actor: { type: 'agent' },
            op: 'set_status',
            status: 'done',
            locked_by: null,
            reason: `Passed verification & merged (${merge.commitSha?.slice(0, 7)})`,
            override_human_owner: false,
          });
          report.completed.push(task.task_id);
          removeTaskWorktree(paths.repoRoot, wt.worktreePath);
        } else {
          recordEvent(paths, db, {
            event_id: newEventId(),
            ts: new Date().toISOString(),
            task_id: task.task_id,
            actor: { type: 'agent' },
            op: 'set_status',
            status: 'pending',
            locked_by: null,
            reason: merge.reason,
            override_human_owner: false,
          });
          skipped.add(task.task_id);
        }
        taskFinished = true;
        break;
      }

      // Transient infra failure: backoff without burning retry attempt
      if (!classification.burnsRetryAttempt) {
        transientRetries++;
        log(`${classification.reason}; retrying with ${classification.backoffMs}ms backoff (attempt ${attempt} preserved)`);
        if (!opts.skipBackoffSleep && transientRetries <= 3) {
          await new Promise((r) => setTimeout(r, classification.backoffMs));
          continue;
        }
        skipped.add(task.task_id);
        report.paused.push(task.task_id);
        recordEvent(paths, db, {
          event_id: newEventId(),
          ts: new Date().toISOString(),
          task_id: task.task_id,
          actor: { type: 'agent' },
          op: 'set_status',
          status: 'pending',
          locked_by: null,
          reason: classification.reason,
          override_human_owner: false,
        });
        taskFinished = true;
        break;
      }

      // Deterministic code_logic failure
      const isFinalAttempt = attempt >= cfg.max_attempts;
      let pmPath: string | undefined;
      if (isFinalAttempt) {
        quarantineTaskBranch(paths.repoRoot, wt.worktreePath, wt.quarantineBranch, task.task_id);
        pmPath = writePostmortemFile(paths.postmortemsDir, {
          taskId: task.task_id,
          runId,
          title: `${task.task_id} failed after ${cfg.max_attempts} attempts`,
          rootCause: classification.reason,
          verifyOutput: lastVerifyOutput,
        });
      }

      appendJsonl(paths.indexFile, {
        schema_version: 1,
        run_id: runId,
        ts_start: tsStart,
        ts_end: new Date().toISOString(),
        duration_ms: durationMs,
        task_id: task.task_id,
        agent: 'custom',
        model: 'runner',
        attempt,
        error_class: classification.errorClass,
        status: 'failed',
        verify_cmd: verifyCmd,
        verify_exit_code: verifyRes.exitCode,
        summary: classification.reason,
        files_changed: changed,
        branch: isFinalAttempt ? wt.quarantineBranch : wt.branch,
        postmortem_path: pmPath,
        adr_ids: [],
      } satisfies RunEntry, paths.lockFile);

      recordEvent(paths, db, {
        event_id: newEventId(),
        ts: new Date().toISOString(),
        task_id: task.task_id,
        actor: { type: 'agent' },
        op: 'link_run',
        run_id: runId,
      });

      if (isFinalAttempt) {
        if (pmPath) {
          recordEvent(paths, db, {
            event_id: newEventId(),
            ts: new Date().toISOString(),
            task_id: task.task_id,
            actor: { type: 'agent' },
            op: 'link_postmortem',
            postmortem_path: pmPath,
          });
        }
        recordEvent(paths, db, {
          event_id: newEventId(),
          ts: new Date().toISOString(),
          task_id: task.task_id,
          actor: { type: 'agent' },
          op: 'set_status',
          status: 'blocked',
          locked_by: null,
          branch: wt.quarantineBranch,
          reason: `Hit ${cfg.max_attempts}-attempt retry cap; quarantined at ${wt.quarantineBranch}`,
          override_human_owner: false,
        });
        report.blocked.push(task.task_id);
        await emitAlert(
          {
            event: 'task_blocked',
            project_key: cfg.project_key,
            task_id: task.task_id,
            message: `Hit ${cfg.max_attempts}-attempt cap; quarantined on ${wt.quarantineBranch}`,
            ts: new Date().toISOString(),
          },
          { webhookUrl: cfg.alerts.webhook_url, log },
        );
        taskFinished = true;
        break;
      }

      attempt++;
    }

    syncLedgerFromDisk(paths, db);
  }

  return report;
}
