import { mkdirSync, openSync, writeSync, closeSync, readFileSync, unlinkSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function withWriteLock<T>(
  lockPath: string,
  fn: () => T,
  timeoutMs = 5000,
): T {
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let fd: number | null = null;

  while (fd === null) {
    try {
      fd = openSync(lockPath, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, ts: new Date().toISOString() }));
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;

      // Recover stale lock if owner PID is gone
      if (existsSync(lockPath)) {
        try {
          const content = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number };
          if (typeof content.pid === 'number' && !isPidAlive(content.pid)) {
            unlinkSync(lockPath);
            continue;
          }
        } catch {
          // Malformed or racing lock file; wait and retry
        }
      }

      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for write lock: ${lockPath}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }

  try {
    return fn();
  } finally {
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}
