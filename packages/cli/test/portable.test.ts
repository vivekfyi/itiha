import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runInit } from '../src/commands/init.js';
import { runBoardCreate } from '../src/commands/board.js';
import { runDoctor } from '../src/commands/doctor.js';
import { readDashboard, dashboard } from '../src/commands/dashboard.js';
import { recordCommand, recordRun } from '../src/commands/record.js';
import { runUiExport } from '../src/commands/ui.js';

let repo: string;
const read = (name: string) => readFileSync(join(repo, name), 'utf8');
const write = (name: string, text: string) => writeFileSync(join(repo, name), text);
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const create = (title = 'Review status') => runBoardCreate({ repo, title, owner: 'agent' }).task_id;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'itiha-portable-'));
  runInit({ repo, key: 'APP', name: 'Sample' });
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

it('merges opt-in instructions and MCP config once without replacing unrelated entries', () => {
  write('AGENTS.md', 'Keep this');
  write('.mcp.json', '{"mcpServers":{"other":{"command":"example"}}}');
  mkdirSync(join(repo, '.codex'));
  write('.codex/config.toml', '# preserve\\nmodel = "custom"\\n'.replaceAll('\\n', '\n'));
  for (let i = 0; i < 2; i++) runInit({ repo, agents: 'auto' });
  expect(read('AGENTS.md')).toMatch(/^Keep this/);
  expect(read('CLAUDE.md').match(/itiha:project-memory/g)).toHaveLength(1);
  expect(read('.cursor/rules/itiha.mdc')).toContain('alwaysApply: true');
  expect(JSON.parse(read('.mcp.json')).mcpServers.other.command).toBe('example');
  expect(JSON.parse(read('.cursor/mcp.json')).mcpServers.itiha.command).toBe('npx');
  expect(read('.codex/config.toml')).toContain('# preserve');
  expect(read('.codex/config.toml').match(/mcp_servers.itiha/g)).toHaveLength(1);
});

it('does not rewrite malformed MCP settings', () => {
  write('.mcp.json', '{broken');
  expect(() => runInit({ repo, agents: 'auto' })).toThrow('Cannot safely merge');
  expect(read('.mcp.json')).toBe('{broken');
});

it('refreshes compact summaries on board changes, excludes private fields and checks without repair', () => {
  const config = JSON.parse(read('.itiha/config.json'));
  config.scrubber.extra_patterns = ['private-label'];
  write('.itiha/config.json', JSON.stringify(config));
  runBoardCreate({ repo, title: 'Check private-label', description: 'not in summary' });
  const snapshot = read('.itiha/snapshot.json');
  expect(snapshot).toContain('APP-001');
  expect(snapshot).not.toMatch(/sessions|private-label|not in summary/);
  expect(readDashboard(repo, 'check').changed).toEqual([]);
  write('.itiha/dashboard.md', 'old');
  expect(runDoctor(repo).ok).toBe(false);
  expect(read('.itiha/dashboard.md')).toBe('old');
  expect(readDashboard(repo, 'sync').changed).toHaveLength(1);
  expect(read('.itiha/snapshot.json')).toEqual(snapshot);
});

it('renders escaped no-script content plus the React payload', () => {
  create('Check </script><img src=x> $&');
  runUiExport({ repoRoot: repo, outPath: join(repo, 'view.html') });
  const html = read('view.html');
  expect(html).toContain('window.__ITIHA_SNAPSHOT__=');
  const fallback = html.split('<main id="itiha-static"')[1]!.split('</main>')[0]!;
  expect(fallback).toContain('APP-001');
  expect(fallback).toContain('&lt;img src=x&gt; $&amp;');
  expect(html).not.toContain('<img src=x>');
});

it('links starts and finishes by ID, scrubs summaries and never auto-closes tasks', () => {
  const task = create();
  const { run_id } = recordRun('start', { repo, task });
  expect(() => recordRun('start', { repo, task })).toThrow();
  recordRun('start', { repo, task: create('Second task') });
  expect(() => recordRun('finish', { repo, status: 'passed' })).toThrow(/--id/);
  recordRun('finish', { repo, id: run_id, status: 'passed', exitCode: 0, summary: 'PASSWORD=SamplePassword0123' });
  expect(read('.itiha/index.jsonl')).not.toContain('SamplePassword0123');
  const { data, changed } = readDashboard(repo, 'check');
  expect(changed).toEqual([]);
  expect(data.counts.total_runs).toBe(2);
  expect(data.tasks[0]?.status).toEqual('in_progress');
  expect(data.runs.find(r => r.run_id === run_id)?.verify_exit_code).toBe(0);
  expect(() => recordRun('finish', { repo, id: run_id, status: 'passed' })).toThrow();
});

it('rejects human tasks and records the actual result of a verification hook', () => {
  const task = runBoardCreate({ repo, title: 'Human task', owner: 'human' }).task_id;
  expect(() => recordRun('start', { repo, task })).toThrow();
  expect(recordCommand({ repo, task: create() }, [process.execPath, '-e', 'process.exit(7)'])).toBe(7);
  expect(readDashboard(repo).data.runs[0]).toMatchObject({ status: 'failed', verify_exit_code: 7 });
  expect(read('.itiha/index.jsonl')).not.toContain('process.exit(7)');
});

it('commits only the generated files when explicitly requested', async () => {
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('add', 'AGENTS.md');
  await dashboard({ repo, format: 'json', output: join(repo, 'view.json'), commit: true });
  expect(git('ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n'))
    .toEqual(['.itiha/dashboard.md', '.itiha/snapshot.json']);
  expect(git('diff', '--cached', '--name-only').trim()).toBe('AGENTS.md');
});

it('supports image previews and infers JSON from output paths', async () => {
  await dashboard({ repo, format: 'auto', output: join(repo, 'out.json') });
  expect(JSON.parse(read('out.json')).project_key).toBe('APP');
  await dashboard({ repo, format: 'png', output: join(repo, 'out.png') });
  expect(readFileSync(join(repo, 'out.png')).subarray(1, 4).toString()).toBe('PNG');
});
