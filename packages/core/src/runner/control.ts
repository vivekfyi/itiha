import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ItihaPaths } from '../ledger/paths.js';

export type ControlAction = 'running' | 'paused' | 'cancelled';

export interface RunnerControlState {
  global: ControlAction;
  tasks: Record<string, ControlAction>;
  updated_at: string;
}

export function getControlFilePath(paths: ItihaPaths): string {
  return join(paths.ledgerDir, 'runner-control.json');
}

export function readRunnerControl(paths: ItihaPaths): RunnerControlState {
  const file = getControlFilePath(paths);
  if (!existsSync(file)) {
    return { global: 'running', tasks: {}, updated_at: new Date().toISOString() };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<RunnerControlState>;
    return {
      global: parsed.global ?? 'running',
      tasks: parsed.tasks ?? {},
      updated_at: parsed.updated_at ?? new Date().toISOString(),
    };
  } catch {
    return { global: 'running', tasks: {}, updated_at: new Date().toISOString() };
  }
}

export function setRunnerControl(
  paths: ItihaPaths,
  action: 'pause' | 'resume' | 'cancel',
  taskId?: string,
): RunnerControlState {
  const mapped: ControlAction =
    action === 'pause' ? 'paused' : action === 'cancel' ? 'cancelled' : 'running';
  const cur = readRunnerControl(paths);
  const next: RunnerControlState = {
    global: taskId ? cur.global : mapped,
    tasks: taskId ? { ...cur.tasks, [taskId]: mapped } : cur.tasks,
    updated_at: new Date().toISOString(),
  };
  mkdirSync(paths.ledgerDir, { recursive: true });
  writeFileSync(getControlFilePath(paths), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

export function getEffectiveTaskControl(
  paths: ItihaPaths,
  taskId: string,
): ControlAction {
  const state = readRunnerControl(paths);
  if (state.global === 'cancelled') return 'cancelled';
  if (state.tasks[taskId] === 'cancelled') return 'cancelled';
  if (state.global === 'paused') return 'paused';
  return state.tasks[taskId] ?? 'running';
}
