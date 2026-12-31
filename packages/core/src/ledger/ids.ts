import { ulid } from 'ulid';

export function newRunId(): string {
  return `run_${ulid()}`;
}

export function newEventId(): string {
  return `ev_${ulid()}`;
}

export function formatTaskId(projectKey: string, seq: number): string {
  return `${projectKey.toUpperCase()}-${String(seq).padStart(3, '0')}`;
}

export function parseTaskSeq(taskId: string, projectKey: string): number | null {
  const prefix = `${projectKey.toUpperCase()}-`;
  if (!taskId.startsWith(prefix)) return null;
  const num = Number.parseInt(taskId.slice(prefix.length), 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}
