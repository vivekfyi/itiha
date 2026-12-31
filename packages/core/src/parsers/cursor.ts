import { join } from 'node:path';
import type { NativeLogAdapter, ParsedLine } from './types.js';

export const cursorAdapter: NativeLogAdapter = {
  agent: 'cursor',
  label: 'Cursor',
  getDefaultDirs: (homeDir) => [join(homeDir, '.cursor', 'chats')],
  matchesFile: (filePath) => filePath.endsWith('.jsonl') || filePath.endsWith('.json'),
  parseLine(rawObj): ParsedLine | null {
    const ts =
      typeof rawObj.timestamp === 'string'
        ? rawObj.timestamp
        : typeof rawObj.createdAt === 'string'
          ? rawObj.createdAt
          : new Date().toISOString();

    const rawRole = String(rawObj.role ?? rawObj.sender ?? '').toLowerCase();
    let role: ParsedLine['role'] = 'assistant';
    if (rawRole === 'user' || rawRole === 'human') role = 'user';
    else if (rawRole === 'system') role = 'system';
    else if (rawRole === 'tool' || rawRole === 'tool_result') role = 'tool_result';
    else if (rawRole === 'tool_call') role = 'tool_call';

    const text =
      typeof rawObj.content === 'string'
        ? rawObj.content
        : typeof rawObj.text === 'string'
          ? rawObj.text
          : typeof rawObj.message === 'string'
            ? rawObj.message
            : '';

    if (!text.trim()) return null;

    const cwd =
      typeof rawObj.cwd === 'string'
        ? rawObj.cwd
        : typeof rawObj.workspace === 'string'
          ? rawObj.workspace
          : typeof rawObj.workspaceRoot === 'string'
            ? rawObj.workspaceRoot
            : undefined;

    return {
      ts,
      role,
      content: text,
      tool_name: typeof rawObj.toolName === 'string' ? rawObj.toolName : undefined,
      model: typeof rawObj.model === 'string' ? rawObj.model : undefined,
      cwd,
      raw: rawObj,
    };
  },
};
