import { join } from 'node:path';
import type { NativeLogAdapter, ParsedLine } from './types.js';

function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === 'string') parts.push(obj.text);
        else if (obj.type === 'tool_use') {
          parts.push(`[tool_use:${String(obj.name ?? 'unknown')}] ${JSON.stringify(obj.input ?? {})}`);
        } else if (obj.type === 'tool_result') {
          parts.push(extractText(obj.content));
        } else {
          parts.push(JSON.stringify(obj));
        }
      }
    }
    return parts.join('\n').trim();
  }
  if (content && typeof content === 'object') return JSON.stringify(content);
  return '';
}

export const claudeCodeAdapter: NativeLogAdapter = {
  agent: 'claude-code',
  label: 'Claude Code',
  getDefaultDirs: (homeDir) => [join(homeDir, '.claude', 'projects')],
  matchesFile: (filePath) => filePath.endsWith('.jsonl'),
  parseLine(rawObj): ParsedLine | null {
    const type = typeof rawObj.type === 'string' ? rawObj.type : '';
    if (type !== 'user' && type !== 'assistant' && type !== 'system') {
      return null;
    }

    const msg = (rawObj.message ?? {}) as Record<string, unknown>;
    const ts = typeof rawObj.timestamp === 'string' ? rawObj.timestamp : new Date().toISOString();
    const cwd = typeof rawObj.cwd === 'string' ? rawObj.cwd : undefined;
    const model = typeof msg.model === 'string' ? msg.model : undefined;
    const usage = (msg.usage ?? {}) as Record<string, unknown>;

    const tokens =
      typeof usage.input_tokens === 'number' || typeof usage.output_tokens === 'number'
        ? {
            input: typeof usage.input_tokens === 'number' ? usage.input_tokens : 0,
            output: typeof usage.output_tokens === 'number' ? usage.output_tokens : 0,
            cached:
              typeof usage.cache_read_input_tokens === 'number'
                ? usage.cache_read_input_tokens
                : 0,
          }
        : undefined;

    const rawContent = msg.content ?? rawObj.content;
    let role: ParsedLine['role'] = type;
    let toolName: string | undefined;

    if (Array.isArray(rawContent) && rawContent.length > 0) {
      const first = rawContent[0] as Record<string, unknown>;
      if (first?.type === 'tool_use') {
        role = 'tool_call';
        toolName = typeof first.name === 'string' ? first.name : undefined;
      } else if (first?.type === 'tool_result') {
        role = 'tool_result';
      }
    }

    const content = extractText(rawContent);
    if (!content) return null;

    return { ts, role, content, tool_name: toolName, model, cwd, tokens, raw: rawObj };
  },
};
