import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'smol-toml';

const marker = '<!-- itiha:project-memory -->';
const instructions = `${marker}
## Project ledger

- For project status, read .itiha/dashboard.md or .itiha/snapshot.json. If absent, read .itiha/index.jsonl, .itiha/board/tasks.events.jsonl and .itiha/decisions/.
- If available, call open_dashboard or use npx itiha dashboard. For an attachment use npx itiha dashboard --format html.
- Only for assigned, agent-owned work, run npx itiha run start --task KEY-001 (replace the example ID). Keep the returned run ID.
- After verifying, record the real outcome with npx itiha run finish --id RUN_ID --status passed --exit-code 0 --summary "what changed". Use failed and the actual exit code on failure. Never claim a check you did not run.
- Run npx itiha dashboard --sync after ledger edits. Review the summaries with the ledger before committing. Never include credentials or raw transcripts.
`;

const server = { command: 'npx', args: ['-y', 'itiha', 'mcp', '--repo', '.'] };
const entries = ['AGENTS.md', 'CLAUDE.md', '.cursor/rules/itiha.mdc', '.mcp.json',
  '.cursor/mcp.json', '.codex/config.toml'];

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function merge(name: string, old: string) {
  if (name.endsWith('.json')) {
    const config: unknown = JSON.parse(old || '{}');
    if (!object(config)) throw new Error('Expected a JSON object');
    const servers = config.mcpServers === undefined ? {} : config.mcpServers;
    if (!object(servers)) throw new Error('Expected mcpServers object');
    if ('itiha' in servers) return old;
    return JSON.stringify({ ...config, mcpServers: { ...servers, itiha: server } }, null, 2) + '\n';
  }
  if (name.endsWith('.toml')) {
    const config = parse(old);
    if (object(config.mcp_servers) && 'itiha' in config.mcp_servers) return old;
    const next = old + `\n[mcp_servers.itiha]\ncommand = "npx"\nargs = ${JSON.stringify(server.args)}\n`;
    parse(next);
    return next;
  }
  if (old.includes(marker)) return old;
  const prefix = !old && name.endsWith('.mdc') ? '---\nalwaysApply: true\n---\n' : '';
  return old + (old ? '\n\n' : prefix) + instructions;
}

export function inspectAgents(root: string, install = false) {
  const changes: { name: string; path: string; content: string }[] = [];
  const errors: string[] = [];
  for (const name of entries) {
    const path = join(root, name);
    try {
      let current = root;
      for (const part of name.split('/')) {
        current = join(current, part);
        if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Symlink');
      }
      const old = existsSync(path) ? readFileSync(path, 'utf8') : '';
      const content = merge(name, old);
      if (old !== content) changes.push({ name, path, content });
    } catch {
      errors.push(name);
    }
  }
  if (install) {
    if (errors.length) throw new Error(`Cannot safely merge: ${errors.join(', ')}. Check syntax and symlinks.`);
    for (const { path, content } of changes) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
  }
  return { missing: changes.map(c => c.name), errors };
}
