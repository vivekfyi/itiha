import { mkdirSync, openSync, writeSync, closeSync, readFileSync, unlinkSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const heldLocks = new Map<string, number>();

export function withWriteLock<T>(
  lockPath: string,
  fn: () => T,
  timeoutMs = 5000,
): T {
  const key = resolve(lockPath);
  const depth = heldLocks.get(key) ?? 0;
  if (depth > 0) {
    heldLocks.set(key, depth + 1);
    try {
      return fn();
    } finally {
      heldLocks.set(key, depth);
    }
  }

  mkdirSync(dirname(key), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let fd: number | null = null;

  while (fd === null) {
    try {
      fd = openSync(key, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, ts: new Date().toISOString() }));
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;

      // Recover stale lock if owner PID is gone
      if (existsSync(key)) {
        try {
          const content = JSON.parse(readFileSync(key, 'utf8')) as { pid?: number };
          if (typeof content.pid === 'number' && !isPidAlive(content.pid)) {
            unlinkSync(key);
            continue;
          }
        } catch {
          // Malformed or racing lock file; wait and retry
        }
      }

      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for write lock: ${key}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }

  heldLocks.set(key, 1);
  try {
    return fn();
  } finally {
    heldLocks.delete(key);
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
    try {
      unlinkSync(key);
    } catch {
      // ignore
    }
  }
}
