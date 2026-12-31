import type { ItihaConfig, MaterializedTask, ProjectStateSnapshot } from '../schemas/index.js';

/** Minimal glob-to-RegExp converter supporting **, *, and ? without extra deps. */
export function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '^';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re);
}

export function checkAllowedPaths(
  changedFiles: string[],
  allowedPatterns: string[] | null | undefined,
): { ok: boolean; violations: string[] } {
  if (!allowedPatterns || allowedPatterns.length === 0) {
    return { ok: true, violations: [] };
  }
  const matchers = allowedPatterns.map(globToRegExp);
  const violations: string[] = [];
  for (const file of changedFiles) {
    const clean = file.replace(/\\/g, '/').replace(/^\.\//, '');
    // Always allow ledger provenance updates inside .itiha/
    if (clean.startsWith('.itiha/')) continue;
    if (!matchers.some((m) => m.test(clean))) {
      violations.push(clean);
    }
  }
  return { ok: violations.length === 0, violations };
}

export interface BudgetCheckResult {
  ok: boolean;
  reason?: string;
}

export function checkBudgets(
  config: ItihaConfig,
  task: MaterializedTask,
  state: ProjectStateSnapshot,
  overrideMaxCostUsd?: number,
): BudgetCheckResult {
  const taskCap = config.budgets.max_cost_per_task_usd;
  if (typeof taskCap === 'number' && task.telemetry.total_cost_usd >= taskCap) {
    return {
      ok: false,
      reason: `Task ${task.task_id} reached cost cap ($${task.telemetry.total_cost_usd.toFixed(4)} >= $${taskCap.toFixed(2)})`,
    };
  }

  const timeCap = config.budgets.max_duration_per_task_ms;
  if (typeof timeCap === 'number' && task.telemetry.total_duration_ms >= timeCap) {
    return {
      ok: false,
      reason: `Task ${task.task_id} reached max duration (${task.telemetry.total_duration_ms}ms >= ${timeCap}ms)`,
    };
  }

  const projectCap = overrideMaxCostUsd ?? config.budgets.max_cost_per_project_usd;
  if (typeof projectCap === 'number' && state.totals.cost_usd >= projectCap) {
    return {
      ok: false,
      reason: `Project reached cost cap ($${state.totals.cost_usd.toFixed(4)} >= $${projectCap.toFixed(2)})`,
    };
  }

  return { ok: true };
}
