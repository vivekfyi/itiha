import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type * as z from 'zod';
import { withWriteLock } from '../storage/lock.js';

export function appendJsonl(
  filePath: string,
  record: unknown,
  lockPath?: string,
): void {
  const doAppend = () => {
    mkdirSync(dirname(filePath), { recursive: true });
    appendFileSync(filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'a' });
  };
  if (lockPath) {
    withWriteLock(lockPath, doAppend);
  } else {
    doAppend();
  }
}

export function readJsonl<T>(
  filePath: string,
  schema: z.ZodType<T>,
): { items: T[]; errors: Array<{ line: number; message: string }> } {
  if (!existsSync(filePath)) {
    return { items: [], errors: [] };
  }
  const content = readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  const items: T[] = [];
  const errors: Array<{ line: number; message: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    try {
      const raw = JSON.parse(line);
      const parsed = schema.safeParse(raw);
      if (parsed.success) {
        items.push(parsed.data);
      } else {
        errors.push({ line: i + 1, message: parsed.error.message });
      }
    } catch (err) {
      errors.push({ line: i + 1, message: (err as Error).message });
    }
  }

  return { items, errors };
}
