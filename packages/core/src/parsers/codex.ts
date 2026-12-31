import { join } from 'node:path';
import type { NativeLogAdapter, ParsedLine } from './types.js';

export const codexAdapter: NativeLogAdapter = {
  agent: 'codex',
  label: 'OpenAI Codex',
  getDefaultDirs: (homeDir) => [join(homeDir, '.codex', 'sessions')],
  matchesFile: (filePath) => filePath.endsWith('.jsonl'),
  parseLine(rawObj): ParsedLine | null {
    const ts = typeof rawObj.timestamp === 'string' ? rawObj.timestamp : new Date().toISOString();
    const type = typeof rawObj.type === 'string' ? rawObj.type : '';
    const payload = (rawObj.payload ?? rawObj) as Record<string, unknown>;

    if (type === 'session_meta') {
      const cwd = typeof payload.cwd === 'string' ? payload.cwd : undefined;
      if (!cwd) return null;
      return {
        ts,
        role: 'system',
        content: `Codex session started in ${cwd}`,
        cwd,
        model: typeof payload.model === 'string' ? payload.model : undefined,
        raw: rawObj,
      };
    }

    if (type === 'response_item' || type === 'message' || typeof payload.role === 'string') {
      const pType = typeof payload.type === 'string' ? payload.type : '';
      let role: ParsedLine['role'] = 'assistant';
      let toolName: string | undefined;
      let content = '';

      if (pType === 'function_call') {
        role = 'tool_call';
        toolName = typeof payload.name === 'string' ? payload.name : undefined;
        content = `[tool_call:${toolName ?? 'fn'}] ${String(payload.arguments ?? '')}`;
      } else if (pType === 'function_call_output') {
        role = 'tool_result';
        content = typeof payload.output === 'string' ? payload.output : JSON.stringify(payload.output ?? '');
      } else {
        const rawRole = String(payload.role ?? rawObj.role ?? 'assistant');
        role = rawRole === 'user' || rawRole === 'system' ? rawRole : 'assistant';
        if (typeof payload.content === 'string') {
          content = payload.content;
        } else if (Array.isArray(payload.content)) {
          content = payload.content
            .map((c) => {
              if (typeof c === 'string') return c;
              const o = c as Record<string, unknown>;
              return typeof o.text === 'string' ? o.text : JSON.stringify(o);
            })
            .join('\n')
            .trim();
        }
      }

      if (!content) return null;
      return {
        ts,
        role,
        content,
        tool_name: toolName,
        model: typeof payload.model === 'string' ? payload.model : undefined,
        cwd: typeof payload.cwd === 'string' ? payload.cwd : undefined,
        raw: rawObj,
      };
    }

    return null;
  },
};
